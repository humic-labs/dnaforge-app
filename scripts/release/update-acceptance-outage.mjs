#!/usr/bin/env node
import { updateAcceptanceOutage } from '../lib/update-acceptance-outage.mjs';

if (process.argv.length !== 4)
  throw new Error('Usage: update-acceptance-outage.mjs <previous-version> <primary-base>');
process.stdout.write(JSON.stringify(updateAcceptanceOutage(process.argv[2], process.argv[3])));
