"""Create an illustrative *proposal* schema, not an Info Spring API payload.
Optional example validation requires the third-party 'jsonschema' package.
"""
from __future__ import annotations
import copy
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

def text(limit: int = 8000) -> dict:
    return {'type': 'string', 'minLength': 1, 'maxLength': limit}

def obj(properties: dict, required: list[str]) -> dict:
    return {'type': 'object', 'properties': properties, 'required': required,
            'additionalProperties': False}

scope = obj({
    'state': {'enum': ['specified', 'unknown']},
    'description': text(),
}, ['state', 'description'])
evidence = obj({
    'reference_token': text(300),
    'quote': text(16000),
    'proposed_role': {'enum': ['observation', 'premise', 'independent_basis', 'context']},
    'reason': text(),
}, ['reference_token', 'quote', 'proposed_role', 'reason'])

schema = obj({
    'schema_version': {'const': 'info-spring-research-candidate/0.1'},
    'input_token': text(300),
    'kind': {'enum': ['finding', 'procedure', 'lesson']},
    'title': text(1000),
    'question': text(),
    'subject': text(),
    'summary': text(),
    'scope': scope,
    'details': {'type': 'string', 'maxLength': 100000},
    'evidence': {'type': 'array', 'items': evidence, 'maxItems': 128},
    'open_questions': {'type': 'array', 'items': text(), 'maxItems': 128},
    'why_keep': {'enum': ['new_observation', 'reusable_method', 'failure_boundary', 'correct_existing_record', 'explicit_user_request']},
    'suggested_use': text(),
}, ['schema_version', 'input_token', 'kind', 'title', 'question', 'subject', 'summary',
    'scope', 'details', 'evidence', 'open_questions', 'why_keep', 'suggested_use'])
schema['$schema'] = 'https://json-schema.org/draft/2020-12/schema'
schema['title'] = 'Info Spring research-only knowledge proposal'
schema['description'] = ('Design example, not an implemented API. No ID allocation, final confidence, '
                         'global topology edits, deletion, or application authority is delegated to the model. '
                         'String/array limits are transport safety bounds, not readability or truth guarantees.')

sample = {
    'schema_version': 'info-spring-research-candidate/0.1',
    'input_token': 'DEMO_INPUT_001',
    'kind': 'finding',
    'title': '示例：配置 P 的两次测量结果不同',
    'question': '在固定工作负载 W 下，仅改变配置 P 后，测得的周期数如何变化？',
    'subject': '示例仿真器版本 V 的配置 P',
    'summary': '示例记录中，P=1 的单次测量为 120 cycles，P=2 的单次测量为 100 cycles。',
    'scope': {'state': 'specified', 'description': '纯合成测试数据；固定版本 V、工作负载 W；每种配置只测量一次。'},
    'details': '不能从这两次测量直接推出性能机制或其他工作负载下的收益。',
    'evidence': [{
        'reference_token': 'DEMO_REF_001',
        'quote': 'P=1: 120 cycles; P=2: 100 cycles; one run per setting.',
        'proposed_role': 'observation',
        'reason': '记录了两个配置下的单次观测值，不提供机制证明。',
    }],
    'open_questions': ['尚未重复测量，未评估其他工作负载。'],
    'why_keep': 'new_observation',
    'suggested_use': '后续实验设计的观测线索，而非可直接推广的机制结论。',
}


def main() -> None:
    from jsonschema import Draft202012Validator
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)
    validator.validate(sample)
    checks = []
    for key in schema['required']:
        bad = copy.deepcopy(sample)
        bad.pop(key)
        assert list(validator.iter_errors(bad))
        checks.append(f'missing:{key}')
    bad = copy.deepcopy(sample)
    bad['confidence'] = 'verified'
    assert list(validator.iter_errors(bad))
    checks.append('extra_final_confidence_field')
    bad = copy.deepcopy(sample)
    bad['scope']['state'] = 'certain'
    assert list(validator.iter_errors(bad))
    checks.append('unknown_scope_enum')
    bad = copy.deepcopy(sample)
    bad['evidence'][0]['proposed_role'] = 'proven'
    assert list(validator.iter_errors(bad))
    checks.append('unknown_evidence_enum')
    # Two intentionally accepted counterexamples show the boundary of schema validation.
    weak = copy.deepcopy(sample)
    weak['summary'] = '已经完成优化，效果很好。'
    validator.validate(weak)  # Syntactically valid, not necessarily clear or warranted.
    fake = copy.deepcopy(sample)
    fake['evidence'][0]['reference_token'] = 'UNKNOWN_REF'
    validator.validate(fake)  # Existence is a server-side lookup, not a string constraint.
    no_evidence = copy.deepcopy(sample)
    no_evidence['scope'] = {'state': 'unknown', 'description': '当前材料没有说明适用范围。'}
    no_evidence['evidence'] = []
    validator.validate(no_evidence)  # May be saved as unverified; not eligible for confirmation.
    results = {
        'status': 'research_schema_example_only',
        'valid_example_accepted': True,
        'invalid_shape_cases_rejected': len(checks),
        'checks': checks,
        'syntactically_valid_but_vague_summary_accepted': True,
        'unknown_reference_requires_server_validation': True,
        'unknown_scope_and_empty_evidence_can_remain_unverified': True,
        'not_tested': 'Real model compliance; natural-language fidelity; Info Spring writes; client integration.'
    }
    for filename, data in [
        ('knowledge-candidate.schema.json', schema), ('candidate-example.json', sample),
        ('schema-example-results.json', results),
    ]:
        (HERE / filename).write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
