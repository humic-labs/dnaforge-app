#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { respond, runChatJourney } from './native-chat-journey.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
await runChatJourney(root, async ({page, input, marker, rows, step, held, receipt, database}) => {
 let trigger;
function changeTrigger(action, turnId) {
 return execFileSync('python3', ['-c', `import pathlib,sqlite3,sys
path,action,trigger,turn_id=sys.argv[1:]
assert pathlib.Path(path).is_file()
assert trigger.replace('_','').isalnum()
with sqlite3.connect(path,timeout=10) as db:
 if action=='create':
  row=db.execute('SELECT status FROM chat_turns WHERE id=?',(turn_id,)).fetchone()
  assert row==('running',), row
  assert turn_id.replace('-','').isalnum()
  db.execute("CREATE TRIGGER "+trigger+" BEFORE UPDATE OF status ON chat_turns WHEN OLD.id='"+turn_id+"' AND NEW.status<>'running' BEGIN SELECT RAISE(ABORT, 'acceptance terminal write rejected'); END")
 else:
  db.execute('DROP TRIGGER IF EXISTS '+trigger)
 print(action+' '+trigger)
`, database, action, trigger, turnId ?? ''], { encoding: 'utf8' });
}
 try {
 const first=await rows();
 const message=first.messages.find(m=>m.role==='user'&&m.content===`${marker} first`);
 assert.ok(message?.turn_id);
 assert.match(message.turn_id,/^[a-zA-Z0-9-]+$/u);
 trigger=`acceptance_terminal_failure_${Date.now()}`;
 receipt.triggerInstalled=changeTrigger('create',message.turn_id);
 receipt.turnId=message.turn_id;
 await step('terminal commit fault installed for this turn only');
 respond(held.shift(), 'Answer whose terminal commit is rejected.');
 const state=()=>page.evaluate(async()=>{const {useChatStore}=await import('/src/features/ai/hooks/useChat.ts');const s=useChatStore.getState();return {isLoading:s.isLoading,error:s.error,activeTurn:s.activeTurn};});
 await expect.poll(async()=>Boolean((await state()).error)||receipt.errors.some(e=>e.includes('acceptance terminal write rejected')),{timeout:15000}).toBe(true);
 await step('native terminal write rejected and orchestration settled');
 receipt.failureState=await state();
 assert.equal((await rows()).turns.find(t=>t.id===message.turn_id)?.status,'running');
 assert.equal(receipt.failureState.isLoading,true,'Uncommitted terminal state must retain busy ownership');
 await expect(page.getByTestId('ai-stop-button').last()).toBeVisible();
 await input.fill(`${marker} queued after failure`);await input.press('Enter');
 await expect(page.getByTestId('queued-chat-message')).toHaveCount(1);
 assert.equal(held.length,0,'A second provider must not start before the first turn is durably terminal');
 await step('follow-up queued behind the uncommitted turn');
 assert.ok(receipt.errors.every(error=>error.includes('acceptance terminal write rejected')));
 } finally {
  if (trigger) {
    try { receipt.triggerRemoved = changeTrigger('drop'); }
    catch (error) { receipt.triggerCleanupError = String(error); receipt.passed = false; throw error; }
  }
 }
}, {terminalFault: true});
