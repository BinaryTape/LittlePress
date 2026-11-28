// Trusted test preload only (`node --import`): a child test process whose result is asserted as
// a verdict uses the manual deadline clock and never advances it, so no check in that process can
// time out. See manual-deadlines.mjs.
import {manualDeadlines} from './manual-deadlines.mjs';
manualDeadlines();
