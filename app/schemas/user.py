"""账号认证与个人设置。"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, StringConstraints


def password_byte_limit(value: str) -> str:
    if len(value.encode()) > 72:
        raise ValueError("密码的 UTF-8 长度不能超过 72 字节")
    return value


PasswordInput = Annotated[str, StringConstraints(min_length=1, max_length=72), AfterValidator(password_byte_limit)]
NewPassword = Annotated[PasswordInput, StringConstraints(min_length=6, max_length=64)]
Username = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=20)]


class UserRegister(BaseModel):
    username: Username
    password: NewPassword


class UserLogin(BaseModel):
    username: Annotated[str, StringConstraints(min_length=1, max_length=50)]
    password: PasswordInput


class UserOut(BaseModel):
    id: int
    username: str
    is_admin: bool
    created_at: datetime
    onboarding_status: Literal["pending", "started", "done"]

    model_config = {"from_attributes": True}


class OnboardingUpdate(BaseModel):
    action: Literal["start", "finish"]


class Token(BaseModel):
    access_token: str
    refresh_token: str | None = None
    token_type: str = "bearer"


class RefreshRequest(BaseModel):
    refresh_token: str


class DeleteAccountRequest(BaseModel):
    password: PasswordInput


class ChangePasswordRequest(BaseModel):
    password: PasswordInput
    new_password: NewPassword
