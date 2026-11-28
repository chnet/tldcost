import type { Adapter } from '../types.js';
import { allinkl } from './all-inkl.js';
import { checkdomain } from './checkdomain.js';
import { chnetDomains } from './chnet-domains.js';
import { cloudflare } from './cloudflare.js';
import { domainfactory } from './domainfactory.js';
import { hetzner } from './hetzner.js';
import { inwx } from './inwx.js';
import { ionos } from './ionos.js';
import { netcup } from './netcup.js';
import { oneCom } from './one-com.js';
import { porkbun } from './porkbun.js';
import { strato } from './strato.js';
import { unitedDomains } from './united-domains.js';

/** All adapters, by provider id. An adapter only runs when data/providers/<id>.json exists. */
export const ADAPTERS: readonly Adapter[] = [
  allinkl,
  checkdomain,
  chnetDomains,
  cloudflare,
  domainfactory,
  hetzner,
  inwx,
  ionos,
  netcup,
  oneCom,
  porkbun,
  strato,
  unitedDomains,
];
