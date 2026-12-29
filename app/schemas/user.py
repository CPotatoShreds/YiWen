"""账号认证与个人设置。"""

from datetime import datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, Field, StringConstraints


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


class GuideProgress(BaseModel):
    step: str = Field(default="done", pattern=r"^[A-Za-z]{1,32}$")
    path: str = Field(default="/home", max_length=256, pattern=r"^/(home|levels|scenarios|yiwenlu)([/?][a-zA-Z0-9_=&?/-]*)?$")
    pair: int | None = Field(None, ge=0, le=2)


class UserOut(BaseModel):
    id: int
    username: str
    is_admin: bool
    created_at: datetime
    guide: GuideProgress
    volumes_unlocked: bool = False

    model_config = {"from_attributes": True}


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
