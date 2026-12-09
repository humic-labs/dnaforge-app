import { toUserMessage } from '@waypoint/user-messages';
import type { ClipboardEvent, RefObject, KeyboardEvent, ReactNode } from 'react';
import { ChatComposerToolbar } from './ChatComposerToolbar';
import { FilePill, type AttachedFile } from '../chat';
import { ReferenceChip } from './ReferenceChip';
import type { DBEntityReference } from '../../db/entity-references';
const CHAT_COMPOSER_SURFACE_CLASS =
  'chat-composer-surface rounded-2xl border border-border-hover/70 bg-bg-muted/70 shadow-sm transition-all dark:border-border-hover/80 dark:bg-bg-muted';

const DEFAULT_SUGGESTIONS = [
  'Design an inducible E. coli expression construct',
  'Build a yeast fluorescent reporter with the YTK kit',
];

export interface EmptyStateChatComposerProps {
  input: string;
  onInputChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSend: () => void;
  sendDisabled: boolean;
  sendTitle: string;
  isLoading: boolean;
  inputRef: RefObject<HTMLTextAreaElement>;
  error?: string | null;
  placeholder?: string;
  greetingTitle?: string;
  greetingSubtitle?: string;
  suggestions?: string[];
  onSuggestionClick: (suggestion: string) => void;
  renderAssistantRouteSelector: () => ReactNode;
  renderModelControls: () => ReactNode;
  renderRunningRouteStatus: () => ReactNode;
  renderRouteConfigurationPrompt: () => ReactNode;
  renderRouteCheckingStatus: () => ReactNode;
  renderComputeConnectPrompt?: () => ReactNode;
  attachedFiles?: AttachedFile[];
  onRemoveFile?: (id: string) => void;
  onAttachFile?: () => void;
  renderAgentActionsControl?: () => ReactNode;
  composeReferences?: DBEntityReference[];
  onReferenceClick?: (reference: DBEntityReference) => void;
  onReferenceReveal?: (reference: DBEntityReference) => void;
  onRemoveComposeReference?: (id: string) => void;
  isDragOver?: boolean;
  hideInput?: boolean;
}

function ComposerLayout({ welcome, children }: { welcome: boolean; children: ReactNode }) {
  return welcome ? <div className="w-full">{children}</div> : <>{children}</>;
}

export { EmptyStateChatComposer as ChatComposer };

export function EmptyStateChatComposer({
  layout = 'empty',
  hasQueuedMessages = false,
  input,
  onInputChange,
  onKeyDown,
  onPaste,
  onSend,
  sendDisabled,
  sendTitle,
  inputRef,
  error,
  placeholder = layout === 'empty' ? 'Ask AI anything...' : 'Reply...',
  greetingTitle = 'What can I help with?',
  greetingSubtitle,
  suggestions = DEFAULT_SUGGESTIONS,
  onSuggestionClick,
  renderAssistantRouteSelector,
  renderModelControls,
  renderRunningRouteStatus,
  renderRouteConfigurationPrompt,
  renderRouteCheckingStatus,
  renderComputeConnectPrompt,
  attachedFiles = [],
  onRemoveFile,
  onAttachFile,
  renderAgentActionsControl,
  composeReferences = [],
  onReferenceClick,
  onReferenceReveal,
  onRemoveComposeReference,
  isDragOver = false,
  hideInput = false,
}: EmptyStateChatComposerProps & { layout?: 'empty' | 'transcript'; hasQueuedMessages?: boolean }) {
  return (
    <ComposerLayout welcome={layout === 'empty'}>
      {layout === 'empty' && (
        <div className="text-center mb-6">
          <h2 className="text-xl font-semibold text-fg mb-1">{greetingTitle}</h2>
          {greetingSubtitle && <p className="text-sm text-fg-muted">{greetingSubtitle}</p>}
        </div>
      )}

      {layout === 'empty' && error && (
        <div
          data-testid="ai-error"
          className="mb-4 px-3 py-1.5 rounded-lg bg-error/10 border border-error/20"
        >
          <p className="whitespace-pre-line text-xs leading-relaxed text-error">
            {toUserMessage(error, 'assistant.failed')}
          </p>
        </div>
      )}

      {!hideInput && (
        <div
          data-testid="chat-composer"
          data-chat-composer-dirty={
            input.trim().length > 0 || attachedFiles.length > 0 || composeReferences.length > 0
          }
          className={`
            ${CHAT_COMPOSER_SURFACE_CLASS}
            focus-within:ring-2 focus-within:ring-accent/50 focus-within:border-accent/30
            ${layout === 'empty' ? 'mb-4' : 'shadow-lg'}
            ${layout === 'transcript' && hasQueuedMessages ? 'relative z-10' : ''}
            ${isDragOver ? 'ring-2 ring-accent border-accent/50 bg-accent/5' : ''}
          `}
        >
          {(attachedFiles.length > 0 || composeReferences.length > 0) && (
            <div className="flex flex-wrap gap-1 px-3 pt-3">
              {attachedFiles.map((file) => (
                <FilePill key={file.id} file={file} onRemove={() => onRemoveFile?.(file.id)} />
              ))}
              {composeReferences.map((ref) => (
                <ReferenceChip
                  key={ref.id}
                  reference={ref}
                  onClick={onReferenceClick}
                  onReveal={onReferenceReveal}
                  phase="draft"
                  onRemove={() => onRemoveComposeReference?.(ref.id)}
                />
              ))}
            </div>
          )}
          <div className="px-4 pt-2.5" data-testid="chat-composer-input-row">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => {
                onInputChange(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = Math.min(e.target.scrollHeight, 180) + 'px';
              }}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              placeholder={attachedFiles.length > 0 ? 'Add a message or just send...' : placeholder}
              rows={2}
              data-testid="ai-input"
              className="block w-full min-h-[52px] bg-transparent text-sm text-fg placeholder:text-fg-muted
                         focus:outline-none disabled:opacity-50 resize-none overflow-y-auto"
              style={{ maxHeight: '180px' }}
            />
          </div>
          <ChatComposerToolbar
            onAttach={onAttachFile}
            agentActions={renderAgentActionsControl?.()}
            route={renderAssistantRouteSelector()}
            onSend={onSend}
            sendDisabled={sendDisabled}
            sendTitle={sendTitle}
          >
            {renderModelControls()}
            {renderRunningRouteStatus()}
            {renderRouteConfigurationPrompt()}
            {renderRouteCheckingStatus()}
            {renderComputeConnectPrompt?.()}
          </ChatComposerToolbar>
        </div>
      )}

      {layout === 'empty' && (
        <div className="flex flex-wrap items-center justify-center gap-2 text-balance">
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              onClick={() => onSuggestionClick(suggestion)}
              className="px-3 py-1.5 rounded-full border border-border bg-bg text-xs font-medium text-fg-muted
 wp-interactive hover:border-accent/30 transition-colors"
            >
              {suggestion.replaceAll('E. coli', 'E.\u00a0coli')}
            </button>
          ))}
        </div>
      )}
    </ComposerLayout>
  );
}
