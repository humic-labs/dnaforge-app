// @electron-lane manual: builds the sources named by HISTORICAL_BEFORE_COMMIT and HISTORICAL_AFTER_COMMIT, which must share this checkout's lockfile
import { registerHistoricalAcceptance } from './helpers/historical-acceptance';

registerHistoricalAcceptance();
