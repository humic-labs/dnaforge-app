import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { InvitationForm } from './ContactInvitation';
import { beginWorkflowAction, observeWorkflowAction } from '../lib/workflow-telemetry';

const submitContact = vi.fn();
vi.mock('../platform', () => ({ platform: () => ({ feedback: { submitContact } }) }));
const identity = { installationId: 'test-install', accountId: null };
const anonymous = <InvitationForm {...identity} storageKey="invitation" initialEmail="" />;
const work = { workflow: 'file', action: 'create' } as const;
const offline = { track: () => false };
const offer = () => screen.queryByRole('button', { name: 'No thanks' });
function twoDays() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-02-14T12:00:00Z'));
  act(() => {
    observeWorkflowAction({ ...work, actionId: 'first' }, offline);
    observeWorkflowAction({ ...work, actionId: 'first' }, offline);
  });
  expect(offer()).toBeNull();
  vi.setSystemTime(new Date('2026-02-15T12:00:00Z'));
  act(() => {
    observeWorkflowAction({ ...work, initiator: 'system' }, offline);
    beginWorkflowAction(work, offline).fail();
    observeWorkflowAction({ ...work, workflowOrigin: 'projection' }, offline);
  });
  expect(offer()).toBeNull();
  act(() => {
    beginWorkflowAction(work, offline).complete();
  });
}
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  localStorage.clear();
});

it('lets an anonymous user dismiss after two days of work even with analytics off', () => {
  const view = render(anonymous);
  twoDays();
  fireEvent.click(screen.getByText('No thanks'));
  expect(offer()).toBeNull();
  view.unmount();
  render(anonymous);
  act(() => {
    observeWorkflowAction(work, offline);
  });
  expect(offer()).toBeNull();
  expect(submitContact).not.toHaveBeenCalled();
});

it('requires explicit permission even with a prefilled address, retries codes and suppresses a confirmed prompt', async () => {
  const email = 'person@example.org';
  const signedIn = (
    <InvitationForm
      installationId={identity.installationId}
      accountId="account"
      storageKey="signed"
      initialEmail={email}
    />
  );
  const view = render(signedIn);
  twoDays();
  fireEvent.click(screen.getByText("I'm interested"));
  expect(screen.getByLabelText('Email address')).toHaveValue(email);
  const send = screen.getByRole('button', { name: 'Send code' });
  expect(send).toBeDisabled();
  expect(submitContact).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox'));
  submitContact
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  fireEvent.click(send);
  const field = await screen.findByLabelText('Six-digit email code');
  expect(submitContact).toHaveBeenCalledWith({
    ...identity,
    accountId: 'account',
    email,
    consent: true,
    activity: { days: 2, actions: 2, lastActiveAt: '2026-02-15T12:00:00.000Z' },
  });
  fireEvent.change(field, { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t confirm');
  fireEvent.change(field, { target: { value: '987654' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Email confirmed');
  expect(submitContact).toHaveBeenLastCalledWith({
    ...identity,
    accountId: 'account',
    email,
    code: '987654',
  });
  view.unmount();
  render(signedIn);
  expect(offer()).toBeNull();
});

it('keeps the invitation dismissed if the request finishes after dismissal', async () => {
  render(anonymous);
  twoDays();
  fireEvent.click(screen.getByText("I'm interested"));
  fireEvent.change(screen.getByLabelText('Email address'), {
    target: { value: 'person@example.org' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  const pending = Promise.withResolvers<boolean>();
  submitContact.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByText('Send code'));
  fireEvent.click(screen.getByText('Dismiss'));
  await act(async () => {
    pending.resolve(true);
    await pending.promise;
  });
  expect(screen.queryByLabelText('Talk with DNAForge')).toBeNull();
});
