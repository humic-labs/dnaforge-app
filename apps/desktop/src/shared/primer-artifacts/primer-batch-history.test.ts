import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPrimerArtifactOwner } from './primer-artifact-owner';

describe('recording a primer batch in Git history', () => {
  const unused = () => {
    throw new Error('The history commit called an unrelated dependency');
  };
  const owner = createPrimerArtifactOwner({
    recovery: {
      findTrashedPrimerDocument: unused,
      readPrimerRegistryRelationships: unused,
      readPrimerRecoveryDocument: unused,
      getLatestPrimerRecoveryInventory: unused,
      refreshPrimerRecoveryInventory: unused,
      persistPrimerRecoveryReport: unused,
      primerRecoverySourceFingerprint: unused,
      primerRecoveryRelationshipsFingerprint: unused,
      recoverPrimerRecordsInWorkspace: unused,
    },
    io: () => ({
      fs: {
        validateWorkspacePath: async () => true,
        readTextFile: unused,
        stat: unused,
        readFile: unused,
        exists: unused,
        readDir: unused,
        writeWorkspaceTextFileAtomic: unused,
      },
      lims: {
        readPrimerArtifactRevisionState: unused,
        repairEntityProjectionFromAudit: unused,
        revisePrimerArtifact: unused,
        resumePrimerArtifactPublication: unused,
      },
      db: { select: unused, execute: unused, replacePrimerProjection: unused },
    }),
    getCatalogFileForPath: async () => null,
    resolveSequenceDocumentById: unused,
    buildFileDnaSequenceRef: unused,
    archiveLimsEntity: unused,
    buildInlineDnaSequenceRef: unused,
    queryLimsEntities: unused,
    registerLimsEntity: unused,
    restoreLimsEntity: unused,
    updateLimsEntity: unused,
    generateCatalogNumber: unused,
    gitCommitPaths: async () => {
      throw Object.assign(new Error('git add failed with exit code 128'), {
        stderr:
          "fatal: Unable to create '/projects/review-project/.git/index.lock': File exists.\n",
      });
    },
    gitStatus: async () => new Map([['assemblies/Product/product.gb', 'modified']]),
    isGitRepo: async () => true,
    cooperateWithRendererInteraction: unused,
    bindCatalogEntityToFile: unused,
    getCatalogEntity: unused,
    markCatalogFileHistorical: unused,
    markCatalogFileMissing: unused,
    releaseMissingCatalogFilePath: unused,
    registerCatalogEntity: unused,
    primerTmCalculationService: {
      createCalculator: unused,
      estimate: unused,
      calculate: unused,
      estimateLegacyLocal: unused,
    },
    withRendererWorkspaceMutation: async (_root, operation, token) => operation(token),
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs Git's own message and each path's status when the commit fails", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(
      owner.commitPrimerBatchHistory(
        '/projects/review-project',
        ['assemblies/Product/product.gb'],
        new Set(),
        'Finalize assembly product'
      )
    ).resolves.toBe('failed');

    expect(warn).toHaveBeenCalledWith(
      '[PrimerArtifact] Batch primer history commit failed:',
      expect.objectContaining({ message: 'git add failed with exit code 128' }),
      "fatal: Unable to create '/projects/review-project/.git/index.lock': File exists.",
      'modified assemblies/Product/product.gb'
    );
  });
});
