"""官方厂商模型方案的公开 API。"""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, model_validator


class LlmProfileCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    label: str = Field(min_length=1, max_length=50)
    provider: str = Field(min_length=1, max_length=50)
    api_key: str = Field(min_length=1, max_length=4096)
    model: str = Field(min_length=1, max_length=100)


class LlmProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    label: str | None = Field(default=None, min_length=1, max_length=50)
    provider: str | None = Field(default=None, min_length=1, max_length=50)
    model: str | None = Field(default=None, min_length=1, max_length=100)
    api_key: str | None = Field(default=None, max_length=4096)

    @model_validator(mode="after")
    def validate_explicit_fields(self):
        for field in self.model_fields_set & {"label", "provider", "model"}:
            if getattr(self, field) is None:
                raise ValueError(f"{field} 不能为空")
        return self


class LlmProfileOut(BaseModel):
    id: int
    label: str
    provider: str
    base_url: str
    model: str
    has_api_key: bool
    is_active: bool
    created_at: datetime
