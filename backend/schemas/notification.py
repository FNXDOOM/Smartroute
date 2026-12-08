from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class NotificationResponse(BaseModel):
    id: int
    user_id: int
    notification_type: str
    title: str
    message: str
    related_entity_type: str | None = None
    related_entity_id: int | None = None
    notification_metadata: dict | None = None
    is_read: bool
    read_at: datetime | None = None
    created_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class NotificationListResponse(BaseModel):
    status: str
    unread_count: int
    notifications: list[NotificationResponse]


class NotificationReadResponse(BaseModel):
    status: str
    notification: NotificationResponse


class NotificationActionResponse(BaseModel):
    status: str
    updated_count: int = Field(default=0)
