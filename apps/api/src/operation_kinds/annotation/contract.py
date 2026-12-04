"""Verified annotation submission identity shared by managed client adapters."""

from __future__ import annotations

import json

from dnaforge_annotation.contract import AnnotationRequest, AnnotationResult
from dnaforge_annotation.core import clean_sequence
from dnaforge_annotation.identity import annotation_input_revision
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ...operations import (
    InputRevisionMismatch,
    ManagedOperationSubmission,
    OperationSubject,
)
from ...operations.adapters import DEFAULT_MAX_INPUT_BYTES


class ManagedAnnotationInput(AnnotationRequest):
    source_length: int | None = Field(default=None, gt=0)

    def engine_request(self) -> AnnotationRequest:
        if self.source_length is None:
            return self
        return AnnotationRequest(sequence=self.sequence, linear=True)

    def document_result(self, result: AnnotationResult) -> AnnotationResult:
        if self.source_length is None:
            return result
        offset = self.start or 0
        return AnnotationResult(
            sequence_length=self.source_length,
            error=result.error,
            features=[
                feature.model_copy(
                    update={"start": feature.start + offset, "end": feature.end + offset}
                )
                for feature in result.features
            ],
        )


def _queued_input(request: AnnotationRequest) -> AnnotationRequest:
    if request.start is None or request.end is None:
        return request
    if len(request.sequence) < DEFAULT_MAX_INPUT_BYTES and (
        len(json.dumps(request.model_dump(), separators=(",", ":"))) <= DEFAULT_MAX_INPUT_BYTES
    ):
        return request
    source = clean_sequence(request.sequence)
    start, end = request.start, request.end
    if start == 0 and end == len(source):
        return request
    return ManagedAnnotationInput(
        sequence=source[start:end],
        start=start,
        end=end,
        linear=request.linear,
        source_length=len(source),
    )


class AnnotationSubjectInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    scope_id: str = Field(min_length=1, max_length=512)
    subject_id: str = Field(min_length=1, max_length=1024)
    input_revision: str | None = Field(default=None, min_length=1, max_length=512)


class AnnotationSubmission(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    submission_key: str = Field(min_length=1, max_length=256)
    subject: AnnotationSubjectInput
    input: AnnotationRequest

    @field_validator("input")
    @classmethod
    def validate_selection(cls, request: AnnotationRequest) -> AnnotationRequest:
        start, end = request.start, request.end
        if start is None and end is None:
            return request
        if (
            start is None
            or end is None
            or not 0 <= start < end <= len(clean_sequence(request.sequence))
        ):
            raise ValueError("Select a nonempty range inside the sequence.")
        return request


def prepare_annotation_submission(
    submission: AnnotationSubmission,
) -> ManagedOperationSubmission[AnnotationRequest]:
    revision = annotation_input_revision(submission.input)
    expected = submission.subject.input_revision
    if expected is not None and expected != revision:
        raise InputRevisionMismatch(
            "The supplied input revision does not match the analyzed sequence."
        )
    return ManagedOperationSubmission[AnnotationRequest](
        submission_key=submission.submission_key,
        subject=OperationSubject(
            scope_id=submission.subject.scope_id,
            subject_id=submission.subject.subject_id,
            input_revision=revision,
        ),
        input=_queued_input(submission.input),
    )
