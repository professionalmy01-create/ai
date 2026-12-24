import { Link } from 'react-router-dom';
import { Button, Card, EmptyState } from '@/components/ui';

export function NotFoundPage() {
  return (
    <Card>
      <EmptyState
        icon="search"
        title="This page does not exist"
        description="The link may be out of date. Use the navigation to return to a module."
        action={<Link to="/"><Button variant="primary">Back to overview</Button></Link>}
      />
    </Card>
  );
}
