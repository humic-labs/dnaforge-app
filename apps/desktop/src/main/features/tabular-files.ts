import { handleGroup, sendRendererIpc } from '../../shared/ipc-contract';
import { tabularFilesContract } from '../../shared/ipc/tabular-files.contract';
import { RendererOwnerLifecycle } from '../renderer-owner-lifecycle';
import { TabularFileSessionRegistry } from '../tabular-file-session';
import type { MainFeature } from './main-feature';

export function registerTabularFilesIpc(registry: TabularFileSessionRegistry): () => void {
  const owners = new RendererOwnerLifecycle((sender) => {
    void registry.releaseOwner(sender.id);
  });

  return handleGroup(tabularFilesContract, {
    open: async (event, request) => {
      const sender = event.sender;
      const generation = owners.register(sender);
      const response = await registry.open(sender.id, request, (update) => {
        if (!sender.isDestroyed()) {
          sendRendererIpc(sender, 'tabularFiles:sessionUpdated', update);
        }
      });
      if (response.ok) {
        try {
          owners.assertCurrent(sender, generation);
        } catch (error) {
          await registry.close(sender.id, response.sessionId);
          throw error;
        }
      }
      return response;
    },
    readRows: async (event, request) => registry.readRows(event.sender.id, request),
    search: async (event, request) => {
      const sender = event.sender;
      const generation = owners.register(sender);
      const response = await registry.search(sender.id, request, (update) => {
        if (!sender.isDestroyed()) {
          sendRendererIpc(sender, 'tabularFiles:sessionUpdated', update);
        }
      });
      try {
        owners.assertCurrent(sender, generation);
      } catch (error) {
        registry.cancelSearch(sender.id, {
          sessionId: request.sessionId,
          searchId: request.searchId,
        });
        throw error;
      }
      return response;
    },
    cancelSearch: async (event, request) => {
      registry.cancelSearch(event.sender.id, request);
    },
    close: async (event, sessionId) => {
      await registry.close(event.sender.id, sessionId);
    },
  });
}

const tabularFileSessions = new TabularFileSessionRegistry();

export const tabularFilesFeature: MainFeature = {
  id: 'tabular-files',
  registerIpc: () => registerTabularFilesIpc(tabularFileSessions),
  shutdown: {
    name: 'tabular-files',
    run: () => tabularFileSessions.closeAll(),
  },
};
