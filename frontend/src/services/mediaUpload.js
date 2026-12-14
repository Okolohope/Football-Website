import { GO_API_BASE } from "./apiBase";

export async function uploadMedia(file, type, getToken) {
  const token = await getToken();
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(`${GO_API_BASE}/api/media/presign`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ type, filename: file.name, contentType: file.type }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.message || result.error || "Could not prepare media upload.");
    error.code = result.error;
    error.data = result;
    throw error;
  }
  const uploaded = await fetch(result.presignedUrl, {
    method: "PUT",
    headers: { "Content-Type": file.type },
    body: file,
  });
  if (!uploaded.ok) throw new Error("Media upload failed. Please try again.");
  return {
    objectKey: result.objectKey,
    mediaType: file.type.startsWith("video/") ? "video" : "image",
  };
}
