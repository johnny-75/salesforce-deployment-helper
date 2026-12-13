import { createFileRoute } from "@tanstack/react-router";
import { ProjectWizard } from "@/components/projects/wizard";
import { WizardPage } from "@/components/projects/wizard-page";

export const Route = createFileRoute("/projects/new/")({
  head: () => ({ meta: [{ title: "New project · Salesforce Prod Deployment Helper" }] }),
  component: () => (
    <WizardPage>
      <ProjectWizard />
    </WizardPage>
  ),
});
