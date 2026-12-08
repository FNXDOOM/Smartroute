from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class UserBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    email: str = Field(..., min_length=3, max_length=320)
    phone: str | None = Field("", max_length=40)
    role: str | None = "passenger"
    driver_status: str | None = "active"


class UserUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    email: str | None = Field(None, min_length=3, max_length=320)
    phone: str | None = Field(None, max_length=40)
    # Required whenever [email] changes for a local (password) account —
    # an email change without step-up lets a stolen session silently re-bind
    # the account. Clerk-managed accounts cannot change email here at all.
    current_password: str | None = Field(None, min_length=1, max_length=128)


class DriverApplyRequest(BaseModel):
    license_plate: str = Field(..., min_length=2, max_length=30)
    vehicle_model: str | None = Field("Transit Shuttle", max_length=60)
    capacity: int | None = Field(4, ge=1, le=50)


class DriverVerifyRequest(BaseModel):
    status: Literal["active", "rejected", "suspended"] | None = Field(
        "active", description="active | rejected | suspended"
    )


class UserResponse(UserBase):
    id: int
    created_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class UserRegister(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    email: str = Field(..., min_length=3, max_length=320)
    password: str = Field(..., min_length=6, max_length=128)
    phone: str | None = Field("", max_length=40)
    role: str | None = Field(
        "passenger", description="passenger (mobile signup always creates passengers)"
    )


class UserLogin(BaseModel):
    email: str = Field(..., min_length=3, max_length=320)
    password: str = Field(..., min_length=1, max_length=128)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserResponse
