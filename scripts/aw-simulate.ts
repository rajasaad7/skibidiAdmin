// SANDBOX ONLY: move a test transfer forward so the local admin can be tested without real money.
//   AIRWALLEX_ENV=sandbox npx tsx --env-file=.env.local scripts/aw-simulate.ts <Airwallex reference e.g. P261130-XXXXXXX> <PAID|FAILED>
// Then press "Check Airwallex status" on the payout (or reload the payouts page).
import { supabase } from '@/lib/supabase';
import { airwallexIsSandbox, getTransfer, simulateTransferTransition } from '@/lib/airwallex';

if (!airwallexIsSandbox()) throw new Error('Refusing to run: AIRWALLEX_ENV is not "sandbox".');
const [ref, target = 'PAID'] = process.argv.slice(2);
if (!ref) throw new Error('Pass the Airwallex reference shown on the payout.');

const main = async () => {
  const { data: payout } = await supabase.from('publisher_payouts').select('"gatewayTransferId"').eq('transactionId', ref).maybeSingle();
  const id = payout?.gatewayTransferId || ref;
  const order = ['SCHEDULED', 'PROCESSING', 'SENT', 'PAID'];
  const steps = target === 'FAILED' ? ['FAILED'] : order.slice(1);
  for (const next of steps) {
    const now = await getTransfer(id);
    if (now.kind !== 'ok') throw new Error('Transfer not found in the sandbox.');
    if (next !== 'FAILED' && order.indexOf(now.data.status) >= order.indexOf(next)) continue;
    const r = await simulateTransferTransition(id, next, next === 'FAILED' ? 'INVALID_ACCOUNT_NAME_OR_NUMBER' : undefined);
    console.log(`${now.data.status} -> ${next}: ${r.kind === 'ok' ? 'ok' : JSON.stringify(r)}`);
  }
  const end = await getTransfer(id);
  console.log('Airwallex status now:', end.kind === 'ok' ? end.data.status : end.kind);
};
main().catch((e) => { console.error(e.message || e); process.exit(1); });
