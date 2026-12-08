import logging
from typing import Any

import httpx

from config import CLERK_SECRET_KEY

logger = logging.getLogger(__name__)
CLERK_API_BASE = "https://api.clerk.com/v1"


def sync_clerk_user_metadata(
    clerk_user_id: str,
    public_metadata: dict[str, Any],
) -> bool:
    """Sync user metadata to Clerk publicMetadata."""
    if not clerk_user_id:
        return False

    if not CLERK_SECRET_KEY:
        logger.info(
            "CLERK_SECRET_KEY not set; skipped remote Clerk metadata sync for user %s. Local DB updated.",
            clerk_user_id,
        )
        return False

    url = f"{CLERK_API_BASE}/users/{clerk_user_id}/metadata"
    headers = {
        "Authorization": f"Bearer {CLERK_SECRET_KEY}",
        "Content-Type": "application/json",
    }
    payload = {"public_metadata": public_metadata}

    try:
        with httpx.Client(timeout=8.0) as client:
            response = client.patch(url, headers=headers, json=payload)
            if response.status_code in (200, 204):
                logger.info(
                    "Successfully updated Clerk publicMetadata for %s: %s",
                    clerk_user_id,
                    public_metadata,
                )
                return True
            logger.warning(
                "Failed to update Clerk publicMetadata for %s. Status %d",
                clerk_user_id,
                response.status_code,
            )
            return False
    except (httpx.HTTPError, OSError, TypeError, ValueError) as exc:
        logger.warning(
            "Error communicating with Clerk API for user %s: %s",
            clerk_user_id,
            type(exc).__name__,
        )
        return False
    except Exception:
        logger.debug("Unexpected Clerk metadata sync failure", exc_info=True)
        return False
