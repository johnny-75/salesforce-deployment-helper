# Test-only identity provider key pair, used by auth.test.ts to sign SAML responses.

# Never used outside the test suite. Regenerate with:

# openssl req -x509 -newkey rsa:2048 -nodes -keyout saml-idp.key -out saml-idp.crt -days 7300 -subj "/CN=sfdh-test-idp"
