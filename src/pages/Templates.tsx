import { useNavigate } from 'react-router-dom';
import { BUSINESS_TEMPLATES, MODULE_LABEL } from '@/lib/templates';
import { Badge, Button, Card, PageHeader } from '@/components/ui';
import { Icon } from '@/components/icons';

export function TemplatesPage() {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        title="Business templates"
        description="Start with the operating shape of your industry. Templates suggest modules, systems and workflows. Everything stays editable."
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {BUSINESS_TEMPLATES.map((template) => (
          <Card key={template.slug} className="flex flex-col p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[0.95rem] font-semibold tracking-[-0.01em]">{template.name}</h3>
                <p className="muted mt-1 text-xs leading-relaxed">{template.description}</p>
              </div>
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <Icon name="templates" size={15} />
              </span>
            </div>

            <div className="mt-3 flex flex-wrap gap-1">
              {template.modules.map((module) => (
                <Badge key={module} tone="neutral">{MODULE_LABEL[module]}</Badge>
              ))}
            </div>

            <div className="mt-4 space-y-2 border-t pt-3 text-[0.7rem]" style={{ borderColor: 'var(--border)' }}>
              <div>
                <span className="muted w-20 inline-block">Systems</span>
                <span className="font-medium">{template.integrations.length} suggested</span>
              </div>
              <div>
                <span className="muted w-20 inline-block">Workflows</span>
                <span className="font-medium">{template.workflows.length} suggested</span>
              </div>
            </div>

            <div className="mt-4 flex-1">
              <ul className="space-y-1">
                {template.workflows.map((workflow) => (
                  <li key={workflow.name} className="muted flex items-start gap-1.5 text-[0.7rem]">
                    <Icon name="arrow" size={10} className="mt-1 shrink-0 opacity-50" />
                    {workflow.name}
                  </li>
                ))}
              </ul>
            </div>

            <Button
              variant="primary"
              className="mt-4 w-full"
              icon="plus"
              onClick={() => navigate(`/businesses/new?template=${template.slug}`)}
            >
              Use this template
            </Button>
          </Card>
        ))}
      </div>
    </div>
  );
}
