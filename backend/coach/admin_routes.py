import json
import logging
import os
from typing import Annotated
from urllib.parse import urlsplit
from uuid import UUID, uuid4
import boto3
import psycopg
from psycopg.rows import dict_row
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status

from .auth import AuthenticatedUser, get_current_user, get_optional_user
from .config import get_settings

router = APIRouter(prefix="/api", tags=["admin-and-ads"])
logger = logging.getLogger(__name__)


def _get_conn():
    settings = get_settings()
    return psycopg.connect(
        settings.database_url.get_secret_value(),
        row_factory=dict_row,
    )


def _get_s3():
    settings = get_settings()
    bucket = os.getenv("STORAGE_BUCKET") or settings.coach_storage_bucket
    endpoint = settings.aws_endpoint_url_s3
    access_key = settings.aws_access_key_id
    secret_key = settings.aws_secret_access_key
    if not (bucket and access_key and secret_key):
        return None, None
    client = boto3.client(
        "s3",
        endpoint_url=str(endpoint) if endpoint else None,
        aws_access_key_id=access_key.get_secret_value(),
        aws_secret_access_key=secret_key.get_secret_value(),
        region_name=settings.aws_region,
    )
    return client, bucket


def _presign(client, bucket: str | None, key: str | None) -> str:
    if not client or not bucket or not key:
        return ""
    return client.generate_presigned_url(
        "get_object",
        Params={"Bucket": bucket, "Key": key},
        ExpiresIn=3600,
    )


def _delete_object_best_effort(client, bucket: str, key: str) -> None:
    try:
        client.delete_object(Bucket=bucket, Key=key)
    except Exception:
        logger.exception("Could not purge object %s", key)


def _require_admin(current_user: Annotated[AuthenticatedUser, Depends(get_current_user)]) -> AuthenticatedUser:
    allowed = {
        uid.strip()
        for uid in get_settings().elevn_admin_clerk_ids.split(",")
        if uid.strip()
    }
    if current_user.clerk_user_id not in allowed:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required.")
    return current_user


def _log_admin_action(
    conn,
    admin_clerk_id: str,
    action: str,
    target_type: str,
    target_id: str,
    details: dict | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO admin_audit_logs (admin_clerk_id, action, target_type, target_id, details)
        VALUES (%s, %s, %s, %s, %s::jsonb)
        """,
        (admin_clerk_id, action, target_type, str(target_id), json.dumps(details or {})),
    )


def _is_user_adult(conn, clerk_user_id: str | None) -> bool:
    """Use the date of birth supplied in the player's profile for ad eligibility."""
    if not clerk_user_id:
        return False
    row = conn.execute(
        """
        SELECT EXISTS (
            SELECT 1
            FROM player_profiles
            WHERE user_id = %s
              AND date_of_birth <= CURRENT_DATE - INTERVAL '18 years'
        ) AS is_adult
        """,
        (clerk_user_id,),
    ).fetchone()
    return bool(row and row["is_adult"])


# ---------------- PUBLIC AGE-GATED ADS ENDPOINT ----------------

@router.get("/ads/active")
def get_active_ads(
    placement: str | None = None,
    current_user: Annotated[AuthenticatedUser | None, Depends(get_optional_user)] = None,
) -> list[dict]:
    s3, bucket = _get_s3()
    clerk_id = current_user.clerk_user_id if current_user else None

    with _get_conn() as conn:
        is_adult = _is_user_adult(conn, clerk_id)
        query = "SELECT * FROM platform_ads WHERE is_active = TRUE"
        params = []

        if not is_adult:
            query += " AND is_adult_only = FALSE"

        if placement:
            query += " AND placement = %s"
            params.append(placement.upper())

        query += " ORDER BY created_at DESC"
        rows = conn.execute(query, params).fetchall()

    return [
        {
            "id": str(r["id"]),
            "title": r["title"],
            "placement": r["placement"],
            "imageUrl": _presign(s3, bucket, r["image_key"]),
            "targetUrl": r["target_url"],
            "isAdultOnly": r["is_adult_only"],
            "isActive": r["is_active"],
        }
        for r in rows
    ]


# ---------------- ADMIN: NO-CODE AD MANAGER ----------------

@router.get("/admin/ads")
def admin_list_ads(
    _: Annotated[AuthenticatedUser, Depends(_require_admin)],
) -> list[dict]:
    s3, bucket = _get_s3()
    with _get_conn() as conn:
        rows = conn.execute("SELECT * FROM platform_ads ORDER BY created_at DESC").fetchall()
    return [
        {
            "id": str(r["id"]),
            "title": r["title"],
            "placement": r["placement"],
            "imageUrl": _presign(s3, bucket, r["image_key"]),
            "targetUrl": r["target_url"],
            "isAdultOnly": r["is_adult_only"],
            "isActive": r["is_active"],
            "createdBy": r.get("created_by"),
            "updatedBy": r.get("updated_by"),
        }
        for r in rows
    ]


@router.post("/admin/ads", status_code=status.HTTP_201_CREATED)
async def admin_create_ad(
    admin: Annotated[AuthenticatedUser, Depends(_require_admin)],
    title: str = Form(...),
    placement: str = Form(...),
    targetUrl: str = Form(""),
    isAdultOnly: bool = Form(False),
    image: UploadFile = File(...),
) -> dict:
    s3, bucket = _get_s3()
    if not s3 or not bucket:
        raise HTTPException(status_code=503, detail="Object storage is not configured.")

    normalized_placement = placement.upper()
    if normalized_placement not in {"SPLASH_POPUP", "PLAYER_BANNER", "COACH_BANNER"}:
        raise HTTPException(status_code=400, detail="Invalid ad placement.")
    if not title.strip() or len(title.strip()) > 160:
        raise HTTPException(status_code=400, detail="Ad title must be between 1 and 160 characters.")
    destination = targetUrl.strip()
    if destination:
        parsed_url = urlsplit(destination)
        if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc:
            raise HTTPException(status_code=400, detail="Ad destination must be an HTTP or HTTPS URL.")

    if image.content_type not in {"image/jpeg", "image/png", "image/webp"}:
        raise HTTPException(status_code=400, detail="Ad image must be JPEG, PNG, or WebP.")
    data = await image.read(5 * 1024 * 1024 + 1)
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Ad image must be under 5MB.")

    ext = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[image.content_type]
    key = f"ads/{uuid4()}.{ext}"
    s3.put_object(
        Bucket=bucket,
        Key=key,
        Body=data,
        ContentType=image.content_type or "image/png",
    )

    try:
        with _get_conn() as conn:
            row = conn.execute(
                """
                INSERT INTO platform_ads (title, placement, image_key, target_url, is_adult_only, is_active, created_by, updated_by)
                VALUES (%s, %s, %s, %s, %s, TRUE, %s, %s)
                RETURNING id, title, placement, target_url, is_adult_only, is_active, created_by
                """,
                (
                    title.strip(),
                    normalized_placement,
                    key,
                    destination or None,
                    isAdultOnly,
                    admin.clerk_user_id,
                    admin.clerk_user_id,
                ),
            ).fetchone()
            _log_admin_action(
                conn,
                admin.clerk_user_id,
                "AD_CREATED",
                "AD",
                str(row["id"]),
                {"title": title.strip(), "placement": normalized_placement, "isAdultOnly": isAdultOnly},
            )
            conn.commit()
    except Exception:
        _delete_object_best_effort(s3, bucket, key)
        raise
    res = dict(row)
    res["id"] = str(res["id"])
    return res


@router.patch("/admin/ads/{ad_id}/toggle")
def admin_toggle_ad(
    ad_id: UUID,
    admin: Annotated[AuthenticatedUser, Depends(_require_admin)],
) -> dict:
    with _get_conn() as conn:
        row = conn.execute(
            """
            UPDATE platform_ads
            SET is_active = NOT is_active,
                updated_by = %s,
                updated_at = NOW()
            WHERE id = %s
            RETURNING id, title, is_active
            """,
            (admin.clerk_user_id, ad_id),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Ad not found.")
        _log_admin_action(
            conn,
            admin.clerk_user_id,
            "AD_TOGGLED",
            "AD",
            str(ad_id),
            {"title": row["title"], "isActive": row["is_active"]},
        )
        conn.commit()
    return {"id": str(row["id"]), "isActive": row["is_active"]}


@router.delete("/admin/ads/{ad_id}", status_code=status.HTTP_204_NO_CONTENT)
def admin_delete_ad(
    ad_id: UUID,
    admin: Annotated[AuthenticatedUser, Depends(_require_admin)],
) -> None:
    s3, bucket = _get_s3()
    with _get_conn() as conn:
        existing = conn.execute(
            "SELECT title, image_key FROM platform_ads WHERE id = %s",
            (ad_id,),
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Ad not found.")
        conn.execute("DELETE FROM platform_ads WHERE id = %s", (ad_id,))
        _log_admin_action(
            conn,
            admin.clerk_user_id,
            "AD_DELETED",
            "AD",
            str(ad_id),
            {"title": existing["title"]},
        )
        conn.commit()
    if s3 and bucket:
        _delete_object_best_effort(s3, bucket, existing["image_key"])
