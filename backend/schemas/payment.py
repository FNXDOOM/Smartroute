"""Pydantic schemas for payment endpoints."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class PaymentCreate(BaseModel):
    """Starts a Razorpay checkout; no amount/price field here BY DESIGN — the backend computes it from fare table + route distance."""

    ride_request_id: int | None = Field(
        None, ge=1, description="Ride to pay for (optional for wallet top-ups)"
    )
    ride_option_id: str = Field(
        ...,
        min_length=2,
        max_length=40,
        description="Ride option ID; amount is resolved server-side",
    )


class PaymentCheckoutResponse(BaseModel):
    """Everything Checkout needs, public values only — the Razorpay Key Secret is never in any response schema."""

    payment_id: int
    internal_order_id: int
    razorpay_key_id: str
    razorpay_order_id: str
    amount: int = Field(..., description="Amount in paise")
    currency: str
    customer_name: str | None = None
    customer_email: str | None = None
    customer_phone: str | None = None
    ride_request_id: int | None = None
    ride_option_name: str | None = None


class PaymentVerifyRequest(BaseModel):
    """Checkout handler payload posted back for server-side verification."""

    razorpay_order_id: str = Field(..., min_length=1, max_length=64)
    razorpay_payment_id: str = Field(..., min_length=1, max_length=64)
    razorpay_signature: str = Field(..., min_length=1, max_length=256)


class PaymentResponse(BaseModel):
    """Internal payment record. Contains no Razorpay secrets."""

    id: int
    user_id: int
    ride_request_id: int | None = None
    purpose: str
    amount: int
    currency: str
    status: str
    razorpay_order_id: str | None = None
    razorpay_payment_id: str | None = None
    verified: bool
    failure_reason: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class PaymentVerifyResponse(BaseModel):
    payment_id: int
    status: str
    verified: bool
    ride_request_id: int | None = None
    message: str | None = None


class WebhookResponse(BaseModel):
    received: bool
