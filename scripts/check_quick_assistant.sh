#!/usr/bin/env bash
# Independent focused verification; no services, keys, or live data needed.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
python3 -m py_compile ocr_semantic_drafts.py dashboard.py quick_assistant.py quick_task_changes.py quick_reminder_changes.py quick_operation_registry.py quick_intent_router.py quick_ai_provider.py quick_reminder_recurrence.py quick_note_changes.py quick_expense_changes.py quick_colleague_changes.py quick_colleague_delete.py quick_expense_delete.py quick_note_delete.py quick_task_delete.py quick_reminder_delete.py quick_shared_delete.py attachment_cleanup.py check_quick_assistant_live.py
python3 -m unittest -v test_ocr_semantic_drafts.py test_quick_assistant.py test_quick_voice_ai_review.py test_quick_task_changes.py test_quick_reminder_changes.py test_quick_operation_registry.py test_quick_creation_registry.py test_quick_intent_router.py test_quick_task_edit.py test_quick_reminder_edit.py test_quick_ai_provider.py test_quick_provider_gate.py test_quick_reminder_recurrence.py test_quick_note_changes.py test_quick_expense_changes.py test_quick_colleague_changes.py test_quick_colleague_delete.py test_quick_expense_delete.py test_quick_note_delete.py test_quick_task_delete.py test_quick_reminder_delete.py test_quick_shared_delete.py test_attachment_cleanup.py test_colleague_record_links.py test_calendar_record_links.py
node --test test_quick_voice_ai_ui.cjs test_quick_destinations.cjs test_quick_draft.cjs test_quick_shared_entry.cjs test_calendar_record_links.cjs test_ocr_structured_drafts.cjs
echo "=== QUICK ASSISTANT TESTS PASSED ==="
