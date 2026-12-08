import { Command } from '@oclif/core';

/** Placeholder until `sfdh check` lands in SFDH-803. Confirms the CLI is installed. */
export default class Ping extends Command {
  static override description = 'Confirm the sfdh CLI is installed and working.';

  override async run(): Promise<void> {
    this.log(`sfdh ${this.config.version} is installed.`);
  }
}
