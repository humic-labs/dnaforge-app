#!/usr/bin/env node
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { respond, runChatJourney } from './native-chat-journey.mjs';

const root = resolve(process.env.DNAFORGE_VERIFY_ROOT ?? fileURLToPath(new URL('../../..', import.meta.url)));
await runChatJourney(root, async ({page, input, marker, rows, step, held, receipt}) => {
 await input.fill(`${marker} queued`);await input.press('Enter');
 await expect(page.getByTestId('queued-chat-message')).toHaveCount(1);await step('follow-up queued');
 respond(held.shift(), 'First fixture answer.');
 await expect.poll(()=>held.length).toBe(1);await step('queued request advanced');
 await page.getByTestId('ai-stop-button').last().click();
 await expect.poll(async()=>{const r=await rows();const message=r.messages.find(m=>m.role==='user'&&m.content===`${marker} queued`);return r.turns.find(t=>t.id===message?.turn_id)?.status;}).toBe('stopped');
 await step('second request stopped and persisted');
 respond(held.shift(), 'Late fixture answer must not replace stop.');
 const observed=await rows();
 const own=observed.messages.filter(m=>m.role==='user'&&m.content.startsWith(marker));
 assert.equal(own.length,2);assert.equal(own[0].conversation_id,own[1].conversation_id);
 const turns=own.map(m=>observed.turns.find(t=>t.id===m.turn_id));
 assert.deepEqual(turns.map(t=>t.status),['completed','stopped']);
 assert.ok(!observed.messages.some(m=>m.content.includes('Late fixture answer')));
 assert.equal(receipt.errors.length,0);
});
