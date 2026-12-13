-- Token vault: per-tenant key-encryption keys and the encrypted secrets they protect.
-- Plaintext tokens never reach the database; vault_secrets.ciphertext holds a vault envelope.

-- CreateEnum
CREATE TYPE "key_provider" AS ENUM ('local', 'aws_kms');

-- CreateTable
CREATE TABLE "tenant_keys" (
    "tenant_id" UUID NOT NULL,
    "provider" "key_provider" NOT NULL,
    "key_ref" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "destroyed_at" TIMESTAMPTZ(3),

    CONSTRAINT "tenant_keys_pkey" PRIMARY KEY ("tenant_id"),
    -- A key is either live (has a reference) or destroyed (has neither reference nor way back).
    CONSTRAINT "tenant_keys_live_or_destroyed" CHECK (("key_ref" IS NULL) = ("destroyed_at" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "vault_secrets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vault_secrets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vault_secrets_tenant_id_idx" ON "vault_secrets"("tenant_id");

-- AddForeignKey
ALTER TABLE "tenant_keys" ADD CONSTRAINT "tenant_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vault_secrets" ADD CONSTRAINT "vault_secrets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row-level security and grants.
ALTER TABLE "tenant_keys" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenant_keys"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- A key is created once and only ever destroyed: no DELETE, and only the destroy columns change.
GRANT SELECT, INSERT, UPDATE ("key_ref", "destroyed_at") ON "tenant_keys" TO sfdh_app;

ALTER TABLE "vault_secrets" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "vault_secrets"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());
-- A secret's purpose and owner never change; rotation replaces only the ciphertext.
GRANT SELECT, INSERT, DELETE, UPDATE ("ciphertext", "updated_at") ON "vault_secrets" TO sfdh_app;
