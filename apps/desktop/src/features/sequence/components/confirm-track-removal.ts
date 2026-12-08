import { userMessage, userMessageValue, userMessageWithValues } from '@waypoint/user-messages';
import { confirmDialog } from '../../../components/confirm-dialog-store';

export function confirmTrackRemoval(label: string, dependentCount = 0) {
  return confirmDialog({
    title: userMessage('dialog.remove-track'),
    message:
      dependentCount > 0
        ? userMessageWithValues('dialog.remove-value-and-value-combined-value-on-it', {
            value0: userMessageValue(label),
            value1: userMessageValue(dependentCount),
            value2: userMessageValue(
              dependentCount === 1 ? 'view that depends' : 'views that depend'
            ),
          })
        : userMessageWithValues('dialog.are-you-sure-you-want-to-remove-value-from-this-view', {
            value0: userMessageValue(label),
          }),
    confirmLabel: userMessage('dialog.remove-track-other'),
    cancelLabel: userMessage('dialog.keep-track'),
    tone: 'danger',
    safeDefault: true,
  });
}
