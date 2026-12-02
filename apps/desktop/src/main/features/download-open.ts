import { parseDownloadOpen } from '../download-open-url';
import { createDownloadOpenDelivery } from '../download-open';
import type { MainFeature } from './main-feature';

const delivery = createDownloadOpenDelivery(process.platform, process.arch);

export const downloadOpenFeature: MainFeature = {
  id: 'download-open',
  prepare: delivery.start,
  willQuit: delivery.stop,
  onProtocolUrl: (url, context) => {
    if (process.platform !== 'darwin' || !parseDownloadOpen(url)) return false;
    context.activate();
    delivery.open(url);
    return true;
  },
};
