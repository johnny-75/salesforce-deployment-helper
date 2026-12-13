/** Read by the customer AuthGuard: it leaves these routes to the OperatorGuard. */
export const IS_OPERATOR_ROUTE = 'sfdh:operator-route';
/** An operator sign-in route that needs no operator session yet. */
export const OPERATOR_PUBLIC = 'sfdh:operator-public';
/** Accepts an operator session still waiting for its authenticator code. */
export const OPERATOR_ALLOW_MFA_PENDING = 'sfdh:operator-allow-mfa-pending';

/** The request as the operator guard leaves it. */
export interface OperatorRequest {
  operator?: import('./operator.decorators.js').OperatorPrincipal;
}
