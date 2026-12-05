import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrackViewLibrary } from './track-view-library';
import {
  getSavedTrackViewState,
  projectSavedTrackView,
  hasRetainedSessionView,
  withSavedTrackViewState,
  validateTrackViewDocument,
  type SavedTrackView,
} from '../shared/track-view';
import { trackViewFixture as unboundFixture } from '../shared/track-view-fixture';

import { createFileTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';

import {
  buildSequencePackageDocument,
  sequencePackagePaths,
  serializeSequencePackageDocument,
} from '../db/sequence-package';
import {
  prepareSequenceEvidenceRunInMain,
  completeSequenceEvidenceRunInMain,
} from './sequence-package-evidence-publication';
import { serializeSequenceForInPlaceSave } from '@waypoint/sequence-utils';
import { captureSavedFileSource } from './saved-file-sources';
import { savedFileWorkspace } from './saved-file-publication';

import { preparedTrackViewFixture as trackViewFixture } from '../test/fixtures/prepared-track-view';

vi.mock('./features/reference-assets', async () => ({
  bindPreparedTrackViewReference: (await import('../test/fixtures/prepared-track-view')).bindFixtureReference,
}));


function metadataOnly({ resolvedReference: _resolved, ...metadata }: SavedTrackView) {
  return metadata;
}

async function legacyFile(
  libraryRoot: string,
  workspaceRoot: string,
  path: string,
  value: unknown
) {
  const document = validateTrackViewDocument(value);
  const bytes = JSON.stringify(document, null, 2) + '\n';
  await mkdir(dirname(path), { recursive: true });
  await mkdir(libraryRoot, { recursive: true });
  await writeFile(path, bytes);
  const revision = createHash('sha256').update(bytes).digest('hex');
  const workspaceId = savedFileWorkspace(retained.db, workspaceRoot)!.id;
  await captureSavedFileSource(retained.db, {
    workspaceId,
    entityId: document.id,
    path,
    expectedSha256: revision,
  });
  await writeFile(
    join(libraryRoot, document.id + '.location.json'),
    JSON.stringify({ path, workspaceRoot })
  );
  return { document, revision, path, workspaceRoot };
}

async function writeHistoricalRun(project: string) {
  const packageRoot = join(project, 'plasmid');
  const paths = sequencePackagePaths(packageRoot, { productFile: 'reference.gb' });
  const queryPath = join(paths.contentsDir, 'read.fa');
  await mkdir(paths.contentsDir, { recursive: true });
  await mkdir(paths.metaDir, { recursive: true });
  const reference = serializeSequenceForInPlaceSave(
    {
      id: 'reference',
      name: 'reference',
      sequence: 'AACC',
      length: 4,
      circular: false,
      annotations: [],
    },
    paths.productPath
  );
  await writeFile(paths.productPath, reference);
  await writeFile(queryPath, '>read\nAACC\n');
  await writeFile(
    paths.metaPath,
    serializeSequencePackageDocument(
      buildSequencePackageDocument({
        id: 'reference',
        name: 'reference',
        product: { file: 'reference.gb', topology: 'linear' },
      })
    )
  );
  const request = {
    workspaceRoot: project,
    packageRoot,
    packageId: 'reference',
    sourcePath: paths.productPath,
    sessionId: 'run',
    session: {
      name: 'Read review',
      mode: 'one-per-clone' as const,
      createdAt: '2026-01-01T00:00:00Z',
    },
    runId: 'completed-run',
    queries: [{ id: 'read', label: 'read', path: queryPath }],
  };
  const context = {
    db: retained.db,
    runDatabase: <T>(work: () => T) => work(),
    getActiveAccountId: async () => null,
  };
  const { run } = await prepareSequenceEvidenceRunInMain(request, context);
  const inputRevision = 'pairwise-session-alignment-v1:sha256:' + 'c'.repeat(64);
  await completeSequenceEvidenceRunInMain(
    {
      ...request,
      managedOperationId: 'completed',
      inputRevision,
      result: {
        inputRevision,
        referenceRevision: run.reference.sequenceRevision,
        results: [
          {
            queryId: 'read',
            queryRevision:
              'pairwise-query-v1:sha256:' +
              createHash('sha256').update(JSON.stringify('AACC')).digest('hex'),
            alignment: {
              aligned_query: 'AACC',
              aligned_reference: 'AACC',
              identity: 100,
              mutations: [],
              alignment_length: 4,
              gaps: 0,
              matches: 4,
              mismatches: 0,
              query_length: 4,
              reference_length: 4,
            },
          },
        ],
      },
    },
    context
  );
  return { packageRoot, reference };
}

let retained: ReturnType<typeof createFileTestDb>;
beforeEach(() => {
  retained = createFileTestDb('document-source');
  ensureSchema(retained.db,retained.dbPath);
});
afterEach(() => retained.cleanup());
const store = {db:() => retained.db};

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('Track view file authority', () => {
  it.each(['v3','v4'])('upgrades %s on edit, preserving original bytes and old client location across restart', async version => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-upgrade-'));
    roots.push(root);
    const libraryRoot = join(root,'library');
    const project = join(root,'project');
    await mkdir(project);
    const path = join(project,'figures','genes.dnaforge-track-view.json');
    const library = new TrackViewLibrary(libraryRoot,store);
    const fixture = trackViewFixture();
    const first = await legacyFile(libraryRoot,project,path,version === 'v3' ? fixture : withSavedTrackViewState(fixture,getSavedTrackViewState(fixture)));
    const original = await readFile(path);
    const locationPath = join(libraryRoot,first.document.id+'.location.json');
    const location = await readFile(locationPath);
    const state = getSavedTrackViewState(first.document);
    const doc = withSavedTrackViewState(first.document,{...state,archived:true});
    const converted = await library.save({document:doc,baseDocument:first.document,expectedRevision:first.revision});
    expect(converted.path).not.toBe(path);
    expect(converted.workspaceRoot).toBe(project);
    expect(converted.legacyPath).toBe(path);
    expect(await readFile(path)).toEqual(original);
    expect(await readFile(locationPath)).toEqual(location);
    const restart = new TrackViewLibrary(libraryRoot,store);
    expect(await restart.list()).toEqual({views:[metadataOnly(converted)],errors:[]});
    for (const locator of [first.document.id,path,converted.path]) expect(await restart.read(locator)).toEqual(converted);
    await rm(locationPath);
    expect(await restart.read(first.document.id)).toEqual(converted);
    expect((await restart.list()).views).toEqual([metadataOnly(converted)]);
    const renamed = await restart.save({document:{...converted.document,name:'Saved separately'},expectedRevision:converted.revision});
    expect((await restart.read(path)).document.name).toBe('Saved separately');
    expect(await readFile(path)).toEqual(original);
    await expect(restart.save({document:{...first.document,name:'Stale save'},expectedRevision:first.revision})).rejects.toThrow(/upgraded/);
    await writeFile(path,original.toString().replace('Genes','Changed original'));
    await expect(restart.read(path)).rejects.toThrow(/changed after conversion/);
    await expect(restart.read(renamed.path)).rejects.toThrow(/changed after conversion/);
    expect((await readFile(renamed.path,'utf8'))).toContain('Saved separately');
  });
  it('keeps unverified older references recoverable without rewriting their bytes',async()=>{
    const root=await mkdtemp(join(tmpdir(),'unverified-track-view-'));
    roots.push(root);
    const library=new TrackViewLibrary(root,store);
    const path=join(root,'old.dnaforge-track-view.json');
    const bytes=JSON.stringify(unboundFixture());
    await writeFile(path,bytes);
    const opened=await library.read(path);
    expect(opened.resolvedReference).toBeUndefined();
    expect(opened.referenceProblem).toMatch(/no verified reference sequence identity/);
    await expect(library.save({document:{...opened.document,name:'Changed'},expectedRevision:opened.revision,destination:{workspaceRoot:root,path}})).rejects.toThrow(/no verified reference/);
    expect(await readFile(path,'utf8')).toBe(bytes);
  });
  it('prevents two projects from replacing a shared identity during concurrent creation',async()=>{
    const root=await mkdtemp(join(tmpdir(),'track-view-collision-'));
    roots.push(root);
    const library=new TrackViewLibrary(join(root,'library'),store);
    const destinations=await Promise.all(['one','two'].map(async dir=>{
      const workspaceRoot=join(root,dir);
      await mkdir(workspaceRoot);
      return {workspaceRoot,path:join(workspaceRoot,'view.dnaforge-track-view.json')};
    }));
    const results=await Promise.allSettled(destinations.map(destination=>library.save({document:trackViewFixture(),expectedRevision:null,destination})));
    expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);
    expect(results.filter(result=>result.status==='rejected')).toHaveLength(1);
    expect((await library.list()).views).toHaveLength(1);
  });
  it('recovers an edited view after its original moves and keeps a missing result out of backfill', async () => {
    const root=await mkdtemp(join(tmpdir(),'track-view-moved-'));
    roots.push(root);
    const project=join(root,'project');
    await mkdir(project);
    const library = new TrackViewLibrary(join(root,'library'),store);
    const base=trackViewFixture();
    const path=join(project,'plate.dnaforge-track-view.json');
    const { packageRoot, reference } = await writeHistoricalRun(project);
    const doc={...base,viewport:{start0:0,end0:4},reference:{...unboundFixture().reference as object,assemblyId:'reference',chromosomes:[{chrom:'reference',length:4}]},sequenceView:{reference:{kind:'managed-sequence',packageId:'reference',packageRoot},attachments:[],layout:{version:1,rows:[],tracks:{}},alignment:{sessionId:'run',viewMode:'stacked',selectedTrackId:null,trackIds:[],hiddenTrackIds:[]}}};
    const legacy = await legacyFile(join(root,'library'),project,path,doc);
    await rm(join(packageRoot,'reference.gb'));
    const verified = await library.read(path);
    if (verified.resolvedReference?.kind !== 'project-file') throw Error(verified.referenceProblem);
    expect(await readFile(verified.resolvedReference.sourcePath,'utf8')).toBe(reference);
    const state=getSavedTrackViewState(legacy.document);
    const edited = await library.save({document:withSavedTrackViewState({...legacy.document,name:'Edited view'},{...state,archived:true},'run'),expectedRevision:legacy.revision});
    const moved=join(project,'renamed.dnaforge-track-view.json');
    await rename(path,moved);
    const found=await library.read(moved);
    expect(found.document.name).toBe('Edited view');
    expect(found.document.state?.archived).toBe(true);
    const second=await library.save({document:{...found.document,name:'Next edit'},expectedRevision:found.revision,destination:{path:found.path,workspaceRoot:project}});
    expect(second.legacyPath).toBe(moved);
    expect(JSON.parse(await readFile(moved,'utf8')).name).toBe(legacy.document.name);
    expect(JSON.parse(await readFile(edited.path,'utf8')).name).toBe('Edited view');
    await rm(moved);
    const result=await library.list();
    expect(result.views).toHaveLength(0);
    const {id}=retained.db.prepare('SELECT id FROM workspaces WHERE path=?').get(project) as {id:number};
    expect(hasRetainedSessionView(result,'ws'+id,'reference','run')).toBe(true);
    const scoped = await library.list({workspaceRoot:project});
    expect(scoped.retainedSessions).toEqual(result.retainedSessions);
    expect((await library.list({workspaceRoot:null})).retainedSessions).toBeUndefined();
  });
  it('uses the enrolled project identity to reopen after the whole project moves',async()=>{
    const root=await mkdtemp(join(tmpdir(),'track-view-project-move-'));
    roots.push(root);
    const oldRoot=join(root,'original');
    const newRoot=join(root,'relocated');
    await mkdir(oldRoot);
    const libraryRoot=join(root,'library');
    const library=new TrackViewLibrary(libraryRoot,store);
    const filename='genes.dnaforge-track-view.json';
    const saved=await legacyFile(libraryRoot,oldRoot,join(oldRoot,'figures',filename),trackViewFixture());
    const state=getSavedTrackViewState(saved.document);
    const linked=withSavedTrackViewState(saved.document,{...state,associations:[...state.associations,{role:'input',sequenceId:'registered-read'}]});
    const active=await library.save({document:linked,expectedRevision:saved.revision});
    await rename(oldRoot,newRoot);
    retained.db.prepare('UPDATE workspaces SET path=? WHERE path=?').run(newRoot,oldRoot);
    const restart=new TrackViewLibrary(libraryRoot,store);
    const current=await restart.read(saved.document.id);
    expect(current.workspaceRoot).toBe(newRoot);
    expect(current.legacyPath).toBe(join(newRoot,'figures',filename));
    expect(current.revision).toBe(active.revision);
    expect(current.document.state?.associations).toContainEqual({role:'input',sequenceId:'registered-read'});
    expect((await restart.list()).views).toEqual([metadataOnly(current)]);
  });
  it('reports copied files with the same identity in a personal library',async()=>{
    const root=await mkdtemp(join(tmpdir(),'track-view-copy-conflict-'));
    roots.push(root);
    const legacy=JSON.stringify(trackViewFixture());
    await writeFile(join(root,'one.dnaforge-track-view.json'),legacy);
    await writeFile(join(root,'two.dnaforge-track-view.json'),legacy);
    const result=await new TrackViewLibrary(root,store).list();
    expect(result.views).toEqual([]);
    expect(result.errors.some(error=>error.message.includes('same Track View identity'))).toBe(true);
  });
  it('retains unsupported documents and reports them separately',async()=>{
    const root = await mkdtemp(join(tmpdir(),'track-view-opaque-'));
    roots.push(root);
    const path = join(root,'Future.dnaforge-track-view.json');
    const content = JSON.stringify({...trackViewFixture(),schema:'dnaforge.track-view.v99',customPayload:{keep:true}});
    await writeFile(path,content);
    const library = new TrackViewLibrary(root,store);
    const result = await library.list();
    expect(result.views).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(await readFile(path,'utf8')).toBe(content);
  });
  it('projects six physical metadata/document files into five named views after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-mixed-library-'));
    roots.push(root);
    const libraryRoot = join(root, 'library');
    const library = new TrackViewLibrary(libraryRoot,store);
    const expected = [];
    for (let index = 0; index < 5; index++) {
      const workspaceRoot = index === 4 ? libraryRoot : join(root, `project-${index}`);
      await mkdir(workspaceRoot, { recursive: true });
      expected.push(
        await library.save({
          document: {
            ...trackViewFixture(`track-view-mixed-000${index}`),
            name: `Research view ${index}`,
          },
          expectedRevision: null,
          destination: {
            workspaceRoot,
            path: join(workspaceRoot, `View ${index}.dnaforge-track-view.json`),
          },
        })
      );
    }
    expect(await readdir(libraryRoot)).toHaveLength(6);
    const restarted = new TrackViewLibrary(libraryRoot,store);
    const listed = await restarted.list();
    expect(listed.errors).toEqual([]);
    expect(listed.views).toHaveLength(5);
    expect(new Set(listed.views.map((view) => view.document.name))).toEqual(
      new Set(expected.map((view) => view.document.name))
    );
    for (const view of listed.views) expect(metadataOnly(await restarted.read(view.document.id))).toEqual(view);
    await rm(expected[0].path);
    const partial = await restarted.list();
    expect(partial.views).toHaveLength(4);
    expect(partial.errors).toHaveLength(1);
    expect(await readFile(expected[1].path, 'utf8')).toContain('Research view 1');
  });
  it('lists fresh personal and selected project views without opening broken files in other projects',async()=>{
    const root = await mkdtemp(join(tmpdir(),'track-view-scoped-list-'));
    roots.push(root);
    const library = new TrackViewLibrary(join(root,'library'),store);
    const project = join(root,'selected'), other = join(root,'unrelated');
    await Promise.all([mkdir(project),mkdir(other)]);
    const create = (workspaceRoot:string,id:string) => library.save({
      document:trackViewFixture(id),expectedRevision:null,destination:{workspaceRoot,path:join(workspaceRoot,'view.dnaforge-track-view.json')},
    });
    const selected = await create(project,'track-view-selected');
    const foreign = await create(other,'track-view-unrelated');
    const personal = await library.save({document:trackViewFixture('track-view-personal'),expectedRevision:null});
    await writeFile(foreign.path,'invalid json');
    await writeFile(selected.path,JSON.stringify({...selected.document,name:'Changed on disk'}));
    const result = await library.list({workspaceRoot:project});
    expect(result.errors).toEqual([]);
    expect(result.views.map(s=>s.document.name).sort()).toEqual(['Changed on disk',personal.document.name].sort());
    expect((await library.list({workspaceRoot:null})).views.map(s=>s.document.id)).toEqual([personal.document.id]);
    expect((await library.list()).errors).toHaveLength(1);
  });

  it('lists a named file in the default folder exactly once and opens a file by path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const path = join(root, 'My genes.dnaforge-track-view.json');
    const library = new TrackViewLibrary(root,store);
    const saved = await library.save({
      document: trackViewFixture(),
      expectedRevision: null,
      destination: { workspaceRoot: root, path },
    });
    expect(saved.workspaceRoot).toBeUndefined();
    const restarted = new TrackViewLibrary(root,store);
    expect(await restarted.list()).toEqual({ views: [metadataOnly(saved)], errors: [] });
    expect(await restarted.read(path)).toEqual(saved);
    expect(await restarted.read(saved.document.id)).toEqual(saved);
    const renamed = await restarted.save({
      document: { ...saved.document, name: 'Renamed genes' },
      expectedRevision: saved.revision,
    });
    expect(renamed.workspaceRoot).toBeUndefined();
    expect(renamed.path).toBe(path);
    expect(await restarted.read(saved.document.id)).toEqual(renamed);
  });
  it('saves to a chosen project folder and reopens that exact file after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const project = join(root, 'project');
    await mkdir(join(project, 'views'), { recursive: true });
    const path = join(project, 'views', 'My view.dnaforge-track-view.json');
    const library = new TrackViewLibrary(join(root, 'library'),store);
    const saved = await library.save({
      document: trackViewFixture(),
      expectedRevision: null,
      destination: { workspaceRoot: project, path },
    });
    expect(saved.path).toBe(path);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(saved.document);
    const restarted = new TrackViewLibrary(join(root, 'library'),store);
    expect(await restarted.read(saved.document.id)).toEqual(saved);
    expect(await restarted.read(path)).toEqual(saved);
    expect((await restarted.list()).views).toEqual([metadataOnly(saved)]);
    const updated = await restarted.save({
      document: { ...saved.document, name: 'Updated view' },
      expectedRevision: saved.revision,
    });
    expect(updated.path).toBe(path);
    expect(JSON.parse(await readFile(path, 'utf8')).name).toBe('Updated view');
  });

  it('reconciles a restored viewport with a newer track setting on disk', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-reconcile-'));
    roots.push(root);
    const library = new TrackViewLibrary(root,store);
    const base = await library.save({ document: trackViewFixture(), expectedRevision: null });
    const annotation = {
      ...base.document.annotation,
      policy: { isoformMode: 'expanded', laneLimit: 5 },
    };
    await library.save({
      document: { ...base.document, annotation },
      expectedRevision: base.revision,
    });
    const viewport = { start0: 404, end0: 800 };
    const document = { ...base.document, viewport, scope: { kind: 'chromosome', chrom: 'pUC19' } };
    const reopened = new TrackViewLibrary(root,store);
    const result = await reopened.save({
      document,
      baseDocument: base.document,
      expectedRevision: base.revision,
    });
    expect(result.reconciliation).toBe('merged');
    expect(result.path).toBe(base.path);
    expect((await reopened.read(base.document.id)).document).toMatchObject({
      viewport,
      scope: document.scope,
      annotation,
    });
  });

  it('combines independent edits to the same alignment track and preserves its source', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-merge-lane-'));
    roots.push(root);
    const library = new TrackViewLibrary(root,store);
    const track = {
      trackId: 'reads',
      label: 'Reads',
      visible: true,
      trackPx: 340,
      laneHeightPx: 4,
      coverageCutoffDepth: 80,
      source: { bamPath: '/reference/reads.bam', indexPath: '/reference/reads.bam.bai' },
    };
    const base = await library.save({
      document: { ...trackViewFixture(), bamTracks: [track] },
      expectedRevision: null,
    });
    const state = getSavedTrackViewState(base.document);
    const edit = (change: {heightPx?:number; rowHeightPx?:number; coverageCutoffDepth?:number}) =>
      withSavedTrackViewState(base.document,{...state,stack:state.stack.map(instance =>
        instance.kind === 'pileup' ? {...instance,...change} : instance)});
    await library.save({document:edit({heightPx:276,rowHeightPx:3}),expectedRevision:base.revision});
    const local = edit({coverageCutoffDepth:0});
    const saved = await library.save({
      document: local,
      expectedRevision: base.revision,
      baseDocument: base.document,
    });
    expect(saved.reconciliation).toBe('merged');
    const reopened = await new TrackViewLibrary(root,store).read(base.document.id);
    expect(projectSavedTrackView(reopened.document).bamTracks).toEqual([
      { ...track, trackPx: 276, laneHeightPx: 3, coverageCutoffDepth: 0 },
    ]);
    const conflict = await library.save({
      document:edit({coverageCutoffDepth:22}),expectedRevision:base.revision,baseDocument:base.document,
    });
    expect(conflict.reconciliation).toBe('saved-copy');
    expect(projectSavedTrackView(conflict.document).bamTracks[0].coverageCutoffDepth).toBe(22);
    expect(projectSavedTrackView((await library.read(base.document.id)).document).bamTracks[0].coverageCutoffDepth).toBe(0);
  });

  it('keeps both versions of an overlapping viewport edit under distinct saved identities', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-conflict-'));
    roots.push(root);
    const library = new TrackViewLibrary(root,store);
    const base = await library.save({ document: trackViewFixture(), expectedRevision: null });
    const newer = await library.save({
      document: { ...base.document, viewport: { start0: 300, end0: 550 } },
      expectedRevision: base.revision,
    });
    const document = { ...base.document, viewport: { start0: 50, end0: 200 } };
    const draft = { document, baseDocument: base.document, expectedRevision: base.revision };
    const recovered = await library.save(draft);
    expect(recovered.reconciliation).toBe('saved-copy');
    expect(recovered.document.id).not.toBe(base.document.id);
    expect((await library.read(recovered.document.id)).document.viewport).toEqual(
      document.viewport
    );
    expect(await library.read(base.document.id)).toEqual(newer);
    expect((await library.save(draft)).document.id).toBe(recovered.document.id);
    expect((await library.list()).views).toHaveLength(2);
  });

  it('does not follow a symlink out of the personal library when opening a view', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const personal = join(root, 'personal');
    const outside = join(root, 'outside');
    await mkdir(personal);
    await mkdir(outside);
    const fileName = 'Genes.dnaforge-track-view.json';
    await writeFile(join(outside, fileName), JSON.stringify(trackViewFixture()));
    await symlink(outside, join(personal, 'shortcut'), 'dir');
    const library = new TrackViewLibrary(personal,store);
    await expect(library.read(join(personal, 'shortcut', fileName))).rejects.toThrow(
      /inside the owning workspace/
    );
  });

  it('refuses to replace another file at the chosen destination', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const path = join(root, 'Existing.dnaforge-track-view.json');
    await writeFile(path, 'original bytes');
    const library = new TrackViewLibrary(join(root, 'library'),store);
    await expect(
      library.save({
        document: trackViewFixture(),
        expectedRevision: null,
        destination: { workspaceRoot: root, path },
      })
    ).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe('original bytes');
  });

  it('rejects destinations outside the chosen root, including symlink escapes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const project = join(root, 'project');
    const outside = join(root, 'outside');
    await mkdir(project);
    await mkdir(outside);
    await symlink(outside, join(project, 'shortcut'), 'dir');
    const library = new TrackViewLibrary(join(root, 'library'),store);
    for (const path of [
      join(outside, 'View.dnaforge-track-view.json'),
      join(project, 'shortcut', 'View.dnaforge-track-view.json'),
    ]) {
      await expect(
        library.save({
          document: trackViewFixture(),
          expectedRevision: null,
          destination: { workspaceRoot: project, path },
        })
      ).rejects.toThrow();
    }
    await expect(readFile(join(outside, 'View.dnaforge-track-view.json'))).rejects.toThrow();
    expect((await library.list()).views).toEqual([]);
  });

  it('keeps the real file authoritative when the sidebar location index cannot be written', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const libraryRoot = join(root, 'library');
    const document = trackViewFixture();
    await mkdir(join(libraryRoot, `${document.id}.location.json`), { recursive: true });
    const library = new TrackViewLibrary(libraryRoot,store);
    const destination = { workspaceRoot: root, path: join(root, 'View.dnaforge-track-view.json') };
    const saved = await library.save({ document, destination, expectedRevision: null });
    expect(saved.warning).toContain('view file was saved');
    expect(JSON.parse(await readFile(saved.path, 'utf8'))).toEqual(saved.document);
    expect((await library.read(saved.path)).document).toEqual(saved.document);
    const updated = await library.save({
      document: { ...saved.document, name: 'Updated' },
      destination,
      expectedRevision: saved.revision,
    });
    expect(updated.document.name).toBe('Updated');
  });

  it('discovers a named file when its secondary location entry is lost', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const document = trackViewFixture();
    await writeFile(join(root, 'Genes.dnaforge-track-view.json'), JSON.stringify(document));
    const library = new TrackViewLibrary(root,store);
    const list = await library.list();
    expect(list.views).toHaveLength(1);
    expect(list.errors).toEqual([]);
    expect((await library.read(String(document.id))).document).toEqual(list.views[0].document);
  });

  it('keeps two views on one reference across restart and refuses a stale overwrite', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const library = new TrackViewLibrary(root,store);
    const a = await library.save({ document: trackViewFixture(), expectedRevision: null });
    const b = await library.save({
      document: { ...trackViewFixture('track-view-22222222'), name: 'Coverage' },
      expectedRevision: null,
    });
    expect(a.document.reference).toEqual(b.document.reference);
    const restarted = new TrackViewLibrary(root,store);
    expect((await restarted.list()).views.map((view) => view.document.name).sort()).toEqual([
      'Coverage',
      'Genes',
    ]);
    const updated = await restarted.save({
      document: { ...a.document, name: 'Gene detail' },
      expectedRevision: a.revision,
    });
    await expect(
      library.save({ document: { ...a.document, name: 'Stale' }, expectedRevision: a.revision })
    ).rejects.toThrow(/changed/i);
    expect(JSON.parse(await readFile(updated.path, 'utf8')).name).toBe('Gene detail');
    expect((await restarted.read(b.document.id)).document.name).toBe('Coverage');
  });
  it('reports corrupt files while retaining readable views and rejects path traversal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'track-view-test-'));
    roots.push(root);
    const library = new TrackViewLibrary(root,store);
    await library.save({ document: trackViewFixture(), expectedRevision: null });
    await writeFile(join(root, 'broken.dnaforge-track-view.json'), '{');
    const result = await library.list();
    expect(result.views).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    await expect(library.read('../outside')).rejects.toThrow();
  });
});
