// @vitest-environment jsdom
import { Editor, type JSONContent } from '@tiptap/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  evictNativeNotebookDocumentClient,
  getNativeNotebookDocumentClient,
  NativeNotebookDocumentClient,
  ownsNativeNotebookPage,
} from './notebook-document-client';
import { notifyNotebookDocumentEviction } from './notebook-document-projection';
import { captureNotebookDocumentUpdate, resetNotebookWorkflowForTests } from './notebook-workflow';
import type { NativeNotebookWorkingCopyOwner } from '../../main/notebook-document-owner';
import { createNotebookPackageFixture } from '../../main/__tests__/notebook-package-fixture';
import { readFile, writeFile } from 'node:fs/promises';
import { notebookPackagePaths } from '../../db/notebook-package';
import { NotebookDocumentModel } from '../../shared/notebook-model/document';
import { getNotebookBaseExtensions } from '../../shared/notebook-model/extensions/notebook-model-extensions';
import { NotebookMentionNode } from '../../shared/notebook-model/extensions/notebook-mention-model';
import { NotebookEmbedNode } from '../../shared/notebook-model/extensions/notebook-embed-model';
import { canonicalNotebookJson } from '../../db/notebook-markdown-codec';
import { __resetTelemetryCorrelationForTests } from '../../lib/telemetry-correlation';
import type { NativeNotebookRequest } from '../../shared/notebook-document';
import type { NotebookPublicationState } from '../../shared/notebook-publication';

const state = vi.hoisted(() => ({
  events: [] as Array<{ event: string; properties: Record<string, unknown> }>,
  execute: vi.fn(),
}));
vi.mock('../../lib/analytics', () => ({
  captureAnalyticsOptionalOrigin: () => ({
    consentScope: '550e8400-e29b-41d4-a716-446655440004',
    contextId: '550e8400-e29b-41d4-a716-446655440003',
    processId: '550e8400-e29b-41d4-a716-446655440005',
    classification: 'synthetic',
  }),
  getAnalyticsCaptureGeneration: () => 1,
  getAnalyticsIdentifiedAccountId: () => '550e8400-e29b-41d4-a716-446655440006',
  isAnalyticsCaptureReady: () => true,
  isAnalyticsIdentityIdentified: () => false,
  getMeaningfulActivityAuthority: () => ({
    actorKind: 'test',
    executionMode: 'automated',
    impersonated: false,
  }),
  subscribeAnalyticsCaptureReady: () => () => {},
  trackRendererEvent: (event: string, properties: Record<string, unknown>) => {
    state.events.push({ event, properties });
    return true;
  },
}));
vi.mock('../../platform', () => ({
  platform: () => ({ notebook: { execute: state.execute, onChanged: () => () => {} } }),
}));
vi.mock('./store', () => ({ usePageStore: { getState: () => ({ pages: {} }) } }));

const PAGE = 'notebook';

function paragraph(text: string): JSONContent {
  return new NotebookDocumentModel(
    { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
    'Notebook'
  ).content;
}

const commits = (kind: string) =>
  state.events.filter(
    ({ event, properties }) =>
      event === 'workflow_action_observed' &&
      properties.workflow === 'content' &&
      properties.workflow_action === 'commit' &&
      properties.outcome_kind === kind
  );

let owner: NativeNotebookWorkingCopyOwner | undefined;
let editor: Editor | undefined;

beforeEach(() => {
  state.events = [];
  resetNotebookWorkflowForTests();
  __resetTelemetryCorrelationForTests();
});

afterEach(async () => {
  evictNativeNotebookDocumentClient(PAGE);
  editor?.destroy();
  editor = undefined;
  await owner?.close();
  owner = undefined;
  state.execute.mockReset();
  resetNotebookWorkflowForTests();
});

it('reports the commit of a Save made after a refused Save and Keep my edits', async () => {
  const { authored, client, disk, path } = await authoredNotebook();
  authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LOCAL EDIT');
  await client.flush();

  const markdown = notebookPackagePaths(path).markdownPath;
  await writeFile(
    markdown,
    (await readFile(markdown, 'utf8')).replace('Original note.', 'External note.')
  );
  expect(await client.save()).toBe(false);
  const refusals = commits('notebook_save_conflict');
  expect(refusals).toHaveLength(1);
  expect(commits('notebook_committed')).toEqual([]);

  await client.command({
    kind: 'keep-local',
    expectedCanonicalFingerprint: (await disk()).fingerprint,
  });
  expect(await client.save()).toBe(true);

  expect(canonicalNotebookJson((await disk()).content)).toBe(
    canonicalNotebookJson(authored.getJSON())
  );
  const saved = commits('notebook_committed');
  expect(saved).toHaveLength(1);
  expect(saved[0].properties).toMatchObject({
    action_phase: 'result',
    workflow_status: 'saved',
    success: true,
    record_write_status: 'written',
    record_projection_status: 'ready',
    artifact_correlation_id: refusals[0].properties.artifact_correlation_id,
  });
  expect(saved[0].properties.action_id).not.toBe(refusals[0].properties.action_id);
});

async function authoredNotebook(
  publicationStatus: NotebookPublicationState['status'] = 'settled',
  pooled = false
) {
  const storage = await createNotebookPackageFixture(PAGE, 'Notebook', paragraph('Original note.'));
  let status = publicationStatus;
  let beforeNextPublication: (() => Promise<void>) | null = null;
  const publish = storage.options.publish;
  storage.options.publish = async (...args) => {
    if (beforeNextPublication) {
      const before = beforeNextPublication;
      beforeNextPublication = null;
      await before();
    }
    const result = await publish(...args);
    const canonicalFingerprint = result.source.fingerprint;
    result.source.publication =
      status === 'settled'
        ? { status, canonicalFingerprint, projectionFingerprint: canonicalFingerprint }
        : { status, canonicalFingerprint, reason: 'Owned projection refused.' };
    return result;
  };
  owner = storage.owner;
  const nativeOwner = owner;
  state.execute.mockImplementation((request: NativeNotebookRequest) =>
    nativeOwner.execute(request)
  );
  const client = pooled
    ? getNativeNotebookDocumentClient(PAGE)
    : new NativeNotebookDocumentClient(PAGE);
  await client.initialize();
  editor = new Editor({
    extensions: [...getNotebookBaseExtensions(), NotebookMentionNode, NotebookEmbedNode],
    content: client.snapshot!.copy.content,
    onUpdate: ({ transaction, editor: current }) => {
      const content = current.getJSON();
      captureNotebookDocumentUpdate({
        owner: current,
        pageId: PAGE,
        workspaceRoot: storage.root,
        transaction,
        content,
      });
      client.capture(transaction, content);
    },
  });
  client.attach(editor);
  return {
    client,
    authored: editor,
    disk: storage.load,
    path: storage.path,
    settle: () => {
      status = 'settled';
    },
    holdNextPublication: () => {
      let begin!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        begin = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      beforeNextPublication = async () => {
        begin();
        await released;
      };
      return { started, release };
    },
  };
}

it.each(['pending', 'conflict'] as const)(
  'does not report a committed notebook while its saved publication is %s',
  async (status) => {
    const { client, authored, disk } = await authoredNotebook(status);
    authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LOCAL EDIT');
    await client.flush();

    expect(await client.save()).toBe(false);
    expect(canonicalNotebookJson((await disk()).content)).toBe(
      canonicalNotebookJson(authored.getJSON())
    );
    expect(client.snapshot?.publication?.status).toBe(status);
    expect(commits('notebook_committed')).toEqual([]);
    expect(commits('notebook_save_unconfirmed')).toHaveLength(1);
    expect(commits('notebook_save_unconfirmed')[0].properties).toMatchObject({
      action_phase: 'error',
      success: false,
      record_write_status: 'written',
      record_projection_status: 'failed',
    });
  }
);

it('reports the authored commit once after a pending publication settles on Save retry', async () => {
  const { client, authored, disk, settle } = await authoredNotebook('pending');
  authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LOCAL EDIT');
  await client.flush();
  expect(await client.save()).toBe(false);
  const pendingFingerprint = (await disk()).fingerprint;
  settle();

  expect(await client.save()).toBe(true);
  expect((await disk()).fingerprint).toBe(pendingFingerprint);
  expect(client.snapshot?.publication?.status).toBe('settled');
  const saved = commits('notebook_committed');
  expect(saved).toHaveLength(1);
  expect(saved[0].properties).toMatchObject({
    action_phase: 'result',
    workflow_status: 'saved',
    success: true,
    record_write_status: 'written',
    record_projection_status: 'ready',
  });
  const refused = commits('notebook_save_unconfirmed');
  expect(refused).toHaveLength(1);
  expect(saved[0].properties.artifact_correlation_id).toBe(
    refused[0].properties.artifact_correlation_id
  );
  expect(saved[0].properties.action_id).not.toBe(refused[0].properties.action_id);
});

it.each(['undo', 'redo'] as const)(
  'reports the authored result when Save immediately follows native %s',
  async (direction) => {
    const { client, authored, disk } = await authoredNotebook();
    const original = canonicalNotebookJson(authored.getJSON());
    authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LOCAL EDIT');
    await client.flush();
    expect(await client.save()).toBe(true);
    const edited = canonicalNotebookJson((await disk()).content);
    expect(edited).not.toBe(original);
    if (direction === 'redo') {
      expect(client.history('undo')).toBe(true);
      await client.flush();
      expect(await client.save()).toBe(true);
    }
    state.events = [];

    expect(client.history(direction)).toBe(true);
    expect(await client.save()).toBe(true);

    expect(canonicalNotebookJson((await disk()).content)).toBe(
      direction === 'undo' ? original : edited
    );
    expect(canonicalNotebookJson(authored.getJSON())).toBe(
      canonicalNotebookJson((await disk()).content)
    );
    const saved = commits('notebook_committed');
    expect(saved).toHaveLength(1);
    expect(saved[0].properties).toMatchObject({
      action_phase: 'result',
      workflow_status: 'saved',
      success: true,
      record_write_status: 'written',
      record_projection_status: 'ready',
    });
  }
);

it('retires a native history Save observation when Discard is requested during publication', async () => {
  const { client, authored, disk, holdNextPublication } = await authoredNotebook();
  authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LOCAL EDIT');
  await client.flush();
  expect(await client.save()).toBe(true);
  state.events = [];
  expect(client.history('undo')).toBe(true);
  const held = holdNextPublication();
  const saving = client.save();
  await held.started;

  const discarding = client.discard();
  held.release();
  await Promise.all([saving, discarding]);

  expect(canonicalNotebookJson(authored.getJSON())).toBe(
    canonicalNotebookJson((await disk()).content)
  );
  expect(commits('notebook_committed')).toEqual([]);
  expect(commits('notebook_discarded')).toHaveLength(1);
  expect(await client.save()).toBe(true);
  expect(commits('notebook_committed')).toEqual([]);
});

it('keeps a native history Save capture separate from later typing during publication', async () => {
  const { client, authored, disk, holdNextPublication } = await authoredNotebook();
  const original = canonicalNotebookJson(authored.getJSON());
  authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LOCAL EDIT');
  await client.flush();
  expect(await client.save()).toBe(true);
  state.events = [];
  expect(client.history('undo')).toBe(true);
  const held = holdNextPublication();
  const saving = client.save();
  await held.started;
  authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LATER EDIT');
  const later = canonicalNotebookJson(authored.getJSON());
  held.release();

  expect(await saving).toBe(false);
  expect(canonicalNotebookJson((await disk()).content)).toBe(original);
  expect(canonicalNotebookJson(authored.getJSON())).toBe(later);
  expect(client.dirty).toBe(true);
  expect(commits('notebook_committed')).toHaveLength(1);
  expect(await client.save()).toBe(true);
  expect(canonicalNotebookJson((await disk()).content)).toBe(later);
  const saved = commits('notebook_committed');
  expect(saved).toHaveLength(2);
  expect(saved[0].properties.artifact_correlation_id).not.toBe(
    saved[1].properties.artifact_correlation_id
  );
});

it('does not author a native notebook commit during initial hydration', async () => {
  const { client } = await authoredNotebook();
  await client.flush();
  expect(await client.save()).toBe(true);
  expect(state.events).toEqual([]);
});

it('retires an unacknowledged native history Save when Discard is already queued', async () => {
  const { client, authored, disk } = await authoredNotebook();
  authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LOCAL EDIT');
  await client.flush();
  expect(await client.save()).toBe(true);
  state.events = [];
  let begin!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const execute = state.execute.getMockImplementation()!;
  state.execute.mockImplementation(async (request: NativeNotebookRequest) => {
    if (request.operation.kind === 'undo') {
      begin();
      await released;
    }
    return execute(request);
  });

  expect(client.history('undo')).toBe(true);
  const saving = client.save();
  const discarding = client.discard();
  await started;
  release();
  await Promise.all([saving, discarding]);

  expect(canonicalNotebookJson(authored.getJSON())).toBe(
    canonicalNotebookJson((await disk()).content)
  );
  expect(commits('notebook_committed')).toEqual([]);
  expect(commits('notebook_discarded')).toHaveLength(1);
});

it.each(['acknowledged', 'unacknowledged'] as const)(
  'retires a %s native history Save when its document client is evicted',
  async (acknowledgement) => {
    const { client, authored, holdNextPublication } = await authoredNotebook('settled', true);
    authored.commands.insertContentAt(authored.state.doc.content.size - 1, ' LOCAL EDIT');
    await client.flush();
    expect(await client.save()).toBe(true);
    state.events = [];
    let release!: () => void;
    let started: Promise<void>;
    if (acknowledgement === 'acknowledged') {
      const held = holdNextPublication();
      started = held.started;
      release = held.release;
    } else {
      let begin!: () => void;
      started = new Promise<void>((resolve) => {
        begin = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const execute = state.execute.getMockImplementation()!;
      state.execute.mockImplementation(async (request: NativeNotebookRequest) => {
        if (request.operation.kind === 'undo') {
          begin();
          await released;
        }
        return execute(request);
      });
    }

    expect(client.history('undo')).toBe(true);
    const saving = client.save();
    await started;
    expect(ownsNativeNotebookPage(PAGE)).toBe(true);
    notifyNotebookDocumentEviction([PAGE]);
    expect(ownsNativeNotebookPage(PAGE)).toBe(false);
    expect(getNativeNotebookDocumentClient(PAGE)).not.toBe(client);
    release();
    await saving;

    expect(commits('notebook_committed')).toEqual([]);
    expect(commits('notebook_superseded')).toHaveLength(1);
  }
);
