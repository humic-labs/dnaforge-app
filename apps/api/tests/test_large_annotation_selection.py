import pytest
from dnaforge_annotation.contract import AnnotationFeature, AnnotationRequest, AnnotationResult
from dnaforge_annotation.identity import annotation_input_revision
from pydantic import ValidationError

from src.operation_kinds.annotation import ANNOTATION_OPERATION_KIND
from src.operation_kinds.annotation.contract import (
    AnnotationSubjectInput,
    AnnotationSubmission,
    prepare_annotation_submission,
)


def test_large_selection_fits_queue_and_keeps_full_document_identity():
    limit = ANNOTATION_OPERATION_KIND.limits.max_input_bytes
    source = "A" * limit + "cgt"
    request = AnnotationRequest(sequence=source, start=limit - 1, end=len(source))
    submitted = prepare_annotation_submission(
        AnnotationSubmission(
            subject=AnnotationSubjectInput(scope_id="workspace", subject_id="doc"),
            submission_key="selection",
            input=request,
        )
    )
    assert submitted.subject.input_revision == annotation_input_revision(request)
    queued = submitted.input.model_dump_json()
    assert len(queued) < 256
    frozen = ANNOTATION_OPERATION_KIND.input_model.model_validate_json(queued)
    assert frozen.sequence == "ACGT"
    assert frozen.start == limit - 1
    assert frozen.source_length == len(source)

    assert frozen.engine_request() == AnnotationRequest(sequence="ACGT", linear=True)
    hit = AnnotationFeature(
        name="motif",
        start=1,
        end=3,
        strand=-1,
        identity=100,
        coverage=100,
        fragment=False,
        ref_start=2,
        ref_end=4,
        ref_length=4,
        db_source="nucleotide",
    )
    result = frozen.document_result(AnnotationResult(features=[hit], sequence_length=4))
    assert result.sequence_length == len(source)
    assert result.features == [hit.model_copy(update={"start": limit, "end": limit + 2})]


@pytest.mark.parametrize("start,end", [(None, 3), (0, None), (2, 1), (1, 1), (-1, 3), (1, 5)])
def test_invalid_managed_selection_is_rejected(start, end):
    with pytest.raises(ValidationError, match="range inside the sequence"):
        AnnotationSubmission(
            subject=AnnotationSubjectInput(scope_id="workspace", subject_id="doc"),
            submission_key="selection",
            input=AnnotationRequest(sequence="ACGT", start=start, end=end),
        )
