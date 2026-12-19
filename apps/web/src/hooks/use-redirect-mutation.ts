import { useMutation } from "@tanstack/react-query";

/**
 * A mutation that asks the API where to send the browser, then leaves the app with a full-page
 * navigation (Salesforce and GitHub approvals, SSO). Never `fetch` those addresses.
 *
 * `leaving` stays true after success, so the button stays disabled while the next page loads.
 * `gcTime: 0` drops the answer at once: the address can carry a one-time state value.
 */
export function useRedirectMutation<TVariables = void>(
  start: (variables: TVariables) => Promise<string>,
) {
  const mutation = useMutation({
    mutationFn: start,
    gcTime: 0,
    onSuccess: (url) => window.location.assign(url),
  });
  return { ...mutation, leaving: mutation.isPending || mutation.isSuccess };
}
