from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import Settings, get_settings
from .database import create_pool
from .routes import router
from .platform_routes import router as platform_router
from .slice_two_three_routes import router as slice_two_three_router
from .admin_routes import router as admin_routes
from .storage import ObjectStorage


def create_app(
    settings_override: Settings | None = None,
    initialize_services: bool = True,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        settings = settings_override or get_settings()
        app.state.settings = settings
        app.state.db_pool = create_pool(
            settings) if initialize_services else None
        app.state.object_storage = (
            ObjectStorage(settings)
            if initialize_services and settings.storage_is_configured
            else None
        )
        try:
            yield
        finally:
            if app.state.db_pool is not None:
                app.state.db_pool.close()

    app = FastAPI(
        title="ELEVN Coach API",
        version="0.1.0",
        description="Coach profiles and squads for the ELEVN football platform.",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            str((settings_override or get_settings()).frontend_origin)],
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
    )
    app.include_router(router)
    app.include_router(platform_router)
    app.include_router(slice_two_three_router)
    app.include_router(admin_routes)

    @app.get("/healthz", tags=["health"])
    def health_check() -> dict[str, str]:
        return {"status": "ok", "service": "coach-api"}

    return app


app = create_app()
