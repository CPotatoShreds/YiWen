"""冻结提示词的离线契约。模型执行由 Go 负责。"""
from dataclasses import dataclass

from langchain_core.prompts import ChatPromptTemplate
from pydantic import BaseModel


@dataclass(frozen=True)
class NodeSpec:
    id: str
    template: ChatPromptTemplate
    max_tokens: int | None = None
    temperature: float | None = None
    schema: type[BaseModel] | None = None
    pipes_template: bool = True
