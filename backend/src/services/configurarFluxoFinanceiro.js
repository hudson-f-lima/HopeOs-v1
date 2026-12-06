const { LedgerService } = require('../flow/LedgerService');
const { PaymentOrchestrator } = require('../flow/PaymentOrchestrator');
const { TenantWalletService } = require('../saas/TenantWalletService');
const { BookingDepositService } = require('../flow/BookingDepositService');
const { BookingDepositReservation } = require('./BookingDepositReservation');
const { NoShowGovernanceService } = require('../growth/NoShowGovernanceService');
const { CashbackYieldService } = require('../growth/CashbackYieldService');
const { ClientAccountService } = require('../flow/ClientAccountService');
const { ProfessionalAccountService } = require('../flow/ProfessionalAccountService');

// O bootstrap do provedor homologado fornece o mesmo store transacional usado
// pela inbox. Ativar B2B independe de habilitar a conta PIX de uma filial.
function configurarFluxoFinanceiro(app, { store, adapters, booking, clock = Date.now }) {
  const ledger = new LedgerService(store);
  const payments = new PaymentOrchestrator({ store, adapters, ledger, clock });
  const wallet = new TenantWalletService({ store, ledger, payments });
  const cashbackYield = new CashbackYieldService({ store, ledger, clock });
  const clientAccount = new ClientAccountService({ store, ledger, clock });
  const professionalAccount = new ProfessionalAccountService({ store, ledger, clock });
  app.locals.saasBusiness = { store, wallet, clock };
  app.locals.onda05 = { store, ledger, cashbackYield, clientAccount, professionalAccount, clock };
  if (booking) {
    const deposits = new BookingDepositService({ store, payments, ledger, clock });
    const governance = new NoShowGovernanceService({ store, deposits, clock, timeZone: booking.timeZone });
    app.locals.bookingDepositReservation = new BookingDepositReservation({
      ...booking, store, governance, deposits, clock
    });
  }
  return { wallet, payments, ledger, cashbackYield, clientAccount, professionalAccount };
}
module.exports = { configurarFluxoFinanceiro };
