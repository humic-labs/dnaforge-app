import { describe, expect, it } from 'vitest';
import {
  renderUserMessagePayload,
  toUserMessage,
  userEntityLabel,
  userMessage,
  userMessagePayload,
  userMessagePayloadFromError,
  userMessageValue,
  userMessageWithValues,
  withUserMessage,
} from './catalog';

describe('user-messages catalog and sanitization boundary', () => {
  it.each(['lims.csv', 'db.fasta', 'platform.gb', 'MyError.gb', 'samples/lims.csv.gz'])(
    'preserves legitimate biological filename %s in values and labels',
    (filename) => {
      expect(userMessageValue(filename)).toBe(filename);
      expect(userEntityLabel(filename)).toBe(filename);
      expect(
        userMessageWithValues('notice.saved-value', { value0: userMessageValue(filename) })
      ).toBe(`Saved ${filename}.`);
    }
  );

  it.each([
    ['ANNOTATION_SETUP_OFFLINE', 'annotation.setup.offline'],
    ['ANNOTATION_SETUP_CONNECTION', 'annotation.setup.connection'],
    ['ANNOTATION_SETUP_SERVER', 'annotation.setup.server'],
    ['ANNOTATION_SETUP_STORAGE', 'annotation.setup.storage'],
    ['ANNOTATION_SETUP_WRITE', 'annotation.setup.write'],
    ['ANNOTATION_SETUP_INCOMPLETE', 'annotation.setup.incomplete'],
    ['ANNOTATION_SETUP_WINDOWS_TOOLS', 'annotation.setup.windowsTools'],
    ['ANNOTATION_SETUP_TOOLS', 'annotation.setup.tools'],
    ['ANNOTATION_SETUP_INDEXES', 'annotation.setup.indexes'],
    ['ANNOTATION_SETUP_REFERENCE', 'annotation.setup.reference'],
  ] as const)('renders the recovery action for %s', (code, key) => {
    expect(toUserMessage({ code, message: 'private diagnostic' })).toBe(userMessage(key));
  });

  it('preserves multiline lists in multiline templates while blocking stack traces and diagnostics', () => {
    const projects = '- Alpha\n- Beta';
    expect(userMessageValue(projects)).toBe(projects);
    expect(
      userMessageWithValues(
        'dialog.recovery-copies-the-saved-project-and-database-profile-from-the-pre-en',
        { value0: userMessageValue(projects) }
      )
    ).toContain(projects);

    expect(userMessageValue('TypeError: boom\n    at foo (bar.ts:10:5)')).toBe(
      userMessage('document.untitled')
    );
    expect(userMessageValue('platform.trackViews.list')).toBe(userMessage('document.untitled'));
    expect(userMessageValue('db.execute(secret)')).toBe(userMessage('document.untitled'));
    expect(userMessageValue('VITE_API_URL')).toBe(userMessage('document.untitled'));
    expect(userEntityLabel('Line 1\nLine 2')).toBe(userMessage('document.untitled'));
  });

  it('keeps toUserMessage and userMessagePayloadFromError aligned when re-wrapping errors', () => {
    const err = new Error('private diagnostic');
    withUserMessage(err, 'tracks.unavailable');
    withUserMessage(
      err,
      userMessagePayload('notice.saved-value', { value0: userMessageValue('pUC19.gb') })
    );
    expect(toUserMessage(err)).toBe('Saved pUC19.gb.');
    const extracted = userMessagePayloadFromError(err);
    expect(extracted).not.toBeNull();
    expect(renderUserMessagePayload(extracted!)).toBe('Saved pUC19.gb.');

    withUserMessage(err, 'file.notFound');
    expect(toUserMessage(err)).toBe(userMessage('file.notFound'));
    const extractedKey = userMessagePayloadFromError(err);
    expect(extractedKey).not.toBeNull();
    expect(renderUserMessagePayload(extractedKey!)).toBe(userMessage('file.notFound'));
  });

  it('renders serialized UserMessagePayload directly via toUserMessage across process boundaries', () => {
    const serialized = JSON.parse(
      JSON.stringify(
        userMessagePayload('notice.opened-value', { value0: userMessageValue('lims.csv') })
      )
    );
    expect(toUserMessage(serialized)).toBe('Opened lims.csv.');
    expect(toUserMessage({ userMessagePayload: serialized })).toBe('Opened lims.csv.');
    expect(toUserMessage('unapproved raw server message')).toBe(userMessage('operation.failed'));
  });

  it.each([
    'Photo must be PNG, JPEG, or WebP.',
    'That code is invalid or expired. Try again.',
    'Choose annotations to apply',
    'The remote endpoint does not provide Python 3, which this streaming helper requires.',
  ])('preserves allowlisted catalog text %s through toUserMessage', (approvedText) => {
    expect(toUserMessage(approvedText)).toBe(approvedText);
    expect(toUserMessage(new Error(approvedText))).toBe(approvedText);
  });
});
