const TEXT_ATTACHMENT_SECTION = '\n\nAttached files:\n--- File:';
const FILE_ONLY_PROMPT_PATTERN = /^Please analyze the following (?:file|files):\n\n--- File:/u;

export function collectFinalAssistantIndexes(
  messages: readonly { role: string; turnId?: string | null }[]
): ReadonlySet<number> {
  const latestByTurn = new Map<string, number>();
  let legacyTurn = 0;
  messages.forEach((message, index) => {
    if (message.role === 'user') legacyTurn += 1;
    if (message.role === 'assistant') {
      const key = message.turnId ? `turn:${message.turnId}` : `legacy:${legacyTurn}`;
      latestByTurn.set(key, index);
    }
  });
  return new Set(latestByTurn.values());
}

export function stripAppendedFileContent(content: string): string {
  if (FILE_ONLY_PROMPT_PATTERN.test(content)) return '';
  const attachmentSectionIndex = content.indexOf(TEXT_ATTACHMENT_SECTION);
  return attachmentSectionIndex === -1 ? content : content.slice(0, attachmentSectionIndex);
}
