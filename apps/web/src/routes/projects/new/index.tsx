import { createFileRoute } from "@tanstack/react-router";
import { ProjectWizard } from "@/components/projects/wizard";
import { WizardPage } from "@/components/projects/wizard-page";
import { pageHead } from "@/lib/page-head";

export const Route = createFileRoute("/projects/new/")({
  head: pageHead("New project"),
  component: () => (
    <WizardPage>
      <ProjectWizard />
    </WizardPage>
  ),
});
