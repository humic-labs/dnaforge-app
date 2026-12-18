import { useEffect, useState } from 'react';
import { classifyInternalOperator } from '@waypoint/analytics-policy';
import { observeInvitation } from '../lib/contact-activity';
import { platform } from '../platform';
import type { ContactActivity } from '../shared/ipc/feedback.contract';
import { useAuthStore } from '../stores/auth-store';
import { Button, Checkbox } from './ui/controls';
import { UI_FIELD_CLASS } from './ui/styles';

export function ContactInvitation() {
  const [installationId, setInstallationId] = useState<string | null>(null);
  const state = useAuthStore((s) => s.state);
  const hydrated = useAuthStore((s) => s.hydrated);
  useEffect(() => {
    void platform()
      .feedback?.contactProfile?.()
      .then(setInstallationId)
      .catch(() => {});
  }, []);
  if (
    !installationId ||
    !hydrated ||
    (state.status !== 'signed-in' && state.status !== 'signed-out')
  )
    return null;
  const session = state.status === 'signed-in' ? state.session : null;
  const authority = session?.meaningfulActivityAuthority;
  if (
    classifyInternalOperator(session?.email) ||
    (authority &&
      (authority.actorKind === 'internal' ||
        authority.actorKind === 'test' ||
        authority.executionMode !== 'interactive' ||
        authority.impersonated))
  )
    return null;
  const accountId = session?.accountId ?? null;
  const storageKey = 'contact-invitation:' + installationId + ':' + (accountId ?? 'anonymous');
  return (
    <InvitationForm
      key={storageKey}
      storageKey={storageKey}
      installationId={installationId}
      accountId={accountId}
      initialEmail={session?.email ?? ''}
    />
  );
}

export function InvitationForm({
  storageKey,
  installationId,
  accountId,
  initialEmail,
}: {
  storageKey: string;
  installationId: string;
  accountId: string | null;
  initialEmail: string;
}) {
  const [activity, setActivity] = useState<ContactActivity | null>(null);
  const [step, setStep] = useState<'offer' | 'email' | 'code' | 'done' | 'closed'>('offer');
  const [email, setEmail] = useState(initialEmail);
  const [consent, setConsent] = useState(false);
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    try {
      return observeInvitation(storageKey, setActivity);
    } catch {
      return;
    }
  }, [storageKey]);
  if (!activity || step === 'closed') return null;

  function close(next: 'done' | 'closed') {
    setStep((current) => (current === 'closed' ? 'closed' : next));
    try {
      localStorage.setItem(storageKey, 'closed');
    } catch {
      return;
    }
  }

  async function submit() {
    if (!activity || pending || !consent || !email.trim() || (step !== 'email' && step !== 'code'))
      return;
    setPending(true);
    setFailed(false);
    const identity = { installationId, accountId, email: email.trim() };
    const ok = await platform()
      .feedback.submitContact(
        step === 'email' ? { ...identity, activity, consent: true } : { ...identity, code }
      )
      .catch(() => false);
    setPending(false);
    if (!ok) setFailed(true);
    else if (step === 'code') close('done');
    else setStep((current) => (current === 'closed' ? 'closed' : 'code'));
  }

  return (
    <aside
      aria-label="Talk with DNAForge"
      data-analytics-block=""
      className="ph-no-capture fixed bottom-5 right-5 z-50 max-h-[85vh] w-80 max-w-[90vw] space-y-3 overflow-auto rounded-xl border border-border bg-bg p-4 text-sm text-fg shadow-xl"
    >
      {step === 'offer' ? (
        <>
          <h2 className="font-semibold">Would you talk with the DNAForge team?</h2>
          <p className="text-fg-muted">
            We’d like to hear how you use DNAForge and what gets in your way.
          </p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => close('closed')}>No thanks</Button>
            <Button variant="primary" onClick={() => setStep('email')}>
              I&apos;m interested
            </Button>
          </div>
        </>
      ) : step === 'done' ? (
        <>
          <p role="status">Email confirmed. Thanks for offering to talk with us.</p>
          <Button onClick={() => close('closed')}>Close</Button>
        </>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {step === 'email' ? (
            <>
              <label className="block font-medium">
                Email address
                <input
                  className={UI_FIELD_CLASS}
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={email}
                  disabled={pending}
                  onChange={(e) => setEmail(e.currentTarget.value)}
                />
              </label>
              <label className="flex items-start gap-2">
                <Checkbox
                  checked={consent}
                  required
                  disabled={pending}
                  onChange={(e) => setConsent(e.currentTarget.checked)}
                />
                I agree that DNAForge can email me one-to-one about my experience with the app.
              </label>
              <p className="text-xs text-fg-muted">
                We’ll send a verification code and link your email to this installation
                {accountId ? ' and account' : ''}, your active day and action counts, and when you
                last worked. No marketing emails.
              </p>
            </>
          ) : (
            <>
              <label className="block font-medium">
                Six-digit email code
                <input
                  className={UI_FIELD_CLASS}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  required
                  maxLength={6}
                  value={code}
                  disabled={pending}
                  onChange={(e) => setCode(e.currentTarget.value)}
                />
              </label>
              <p className="text-xs text-fg-muted">
                Check your inbox. The code expires in 10 minutes.
              </p>
              <Button
                variant="link"
                disabled={pending}
                onClick={() => {
                  setCode('');
                  setFailed(false);
                  setStep('email');
                }}
              >
                Change email or request a new code
              </Button>
            </>
          )}
          {failed && (
            <p role="alert" className="text-xs text-error">
              {step === 'email'
                ? 'Couldn’t send a code. Check your address and try again later.'
                : 'Couldn’t confirm your email. Check the code or request a new one.'}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => close('closed')}>Dismiss</Button>
            <Button
              variant="primary"
              type="submit"
              disabled={
                pending || !consent || !email.trim() || (step === 'code' && !/^\d{6}$/.test(code))
              }
            >
              {pending ? 'Please wait…' : step === 'email' ? 'Send code' : 'Confirm email'}
            </Button>
          </div>
        </form>
      )}
    </aside>
  );
}
