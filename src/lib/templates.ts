import type { BusinessTemplate } from '@shared/types';

/**
 * Built-in templates. The same rows are seeded into the business_templates table
 * by supabase/migrations/0001_init.sql. Templates only suggest a starting point;
 * every business can enable or disable each module.
 */
export const BUSINESS_TEMPLATES: BusinessTemplate[] = [
  {
    slug: 'ecommerce',
    name: 'E-commerce',
    industry: 'ecommerce',
    description:
      'Online store operations: catalogue, carts, orders, payments and fulfilment across connected systems.',
    modules: ['customers', 'products', 'orders', 'billing', 'inventory', 'notifications', 'settings'],
    objectives: ['Increase online revenue', 'Reduce failed orders', 'Keep stock accurate'],
    integrations: [
      { name: 'Storefront REST API', kind: 'rest', description: 'Read orders and push stock updates.' },
      { name: 'Payment provider webhook', kind: 'webhook', description: 'Receive payment status events.' },
      { name: 'Warehouse system', kind: 'rest', description: 'Reserve stock and confirm dispatch.' },
    ],
    workflows: [
      { name: 'Order paid → reserve stock', description: 'Reserve inventory when a payment succeeds.', trigger: 'webhook' },
      { name: 'Daily stock sync', description: 'Push catalogue stock to the storefront.', trigger: 'schedule' },
    ],
  },
  {
    slug: 'retail',
    name: 'Retail',
    industry: 'retail',
    description:
      'Physical retail operations: point of sale, stock, purchasing and store-level reporting.',
    modules: ['customers', 'products', 'orders', 'billing', 'inventory', 'notifications', 'settings'],
    objectives: ['Keep shelves stocked', 'Reconcile daily sales', 'Reduce stock-outs'],
    integrations: [
      { name: 'POS REST API', kind: 'rest', description: 'Import sales and refunds.' },
      { name: 'Supplier ordering endpoint', kind: 'rest', description: 'Raise purchase orders.' },
    ],
    workflows: [
      { name: 'Low stock → supplier order', description: 'Create a purchase order when stock drops.', trigger: 'event' },
      { name: 'Close of day reconciliation', description: 'Compare POS totals with recorded sales.', trigger: 'schedule' },
    ],
  },
  {
    slug: 'travel',
    name: 'Travel & tourism',
    industry: 'travel',
    description:
      'Bookings, suppliers, itineraries and traveller notifications for travel operators and agencies.',
    modules: ['customers', 'products', 'orders', 'bookings', 'billing', 'notifications', 'settings'],
    objectives: ['Confirm every booking', 'Reduce supplier mismatches', 'Keep travellers informed'],
    integrations: [
      { name: 'Booking engine REST API', kind: 'rest', description: 'Create and read bookings.' },
      { name: 'Supplier availability API', kind: 'rest', description: 'Check supplier capacity.' },
      { name: 'Traveller notification webhook', kind: 'webhook', description: 'Send itinerary updates.' },
    ],
    workflows: [
      { name: 'Booking created → supplier confirmation', description: 'Book the supplier after a traveller books.', trigger: 'webhook' },
      { name: 'Booking cancelled → notify traveller', description: 'Send cancellation details.', trigger: 'event' },
    ],
  },
  {
    slug: 'services',
    name: 'Service business',
    industry: 'services',
    description:
      'Client work, appointments, quoting and invoicing for agencies, clinics and professional services.',
    modules: ['customers', 'products', 'bookings', 'billing', 'notifications', 'settings'],
    objectives: ['Bill every completed job', 'Reduce no-shows', 'Keep client records accurate'],
    integrations: [
      { name: 'Calendar API', kind: 'rest', description: 'Read and create appointments.' },
      { name: 'Accounting system', kind: 'rest', description: 'Record invoices and payments.' },
    ],
    workflows: [
      { name: 'Appointment completed → invoice', description: 'Create an invoice after the appointment.', trigger: 'event' },
      { name: 'Invoice overdue → reminder', description: 'Notify the client about an overdue invoice.', trigger: 'schedule' },
    ],
  },
  {
    slug: 'saas',
    name: 'SaaS business',
    industry: 'saas',
    description:
      'Subscriptions, seats, usage billing and lifecycle messaging for software products.',
    modules: ['customers', 'products', 'orders', 'billing', 'notifications', 'settings'],
    objectives: ['Reduce churn', 'Bill subscriptions correctly', 'Keep entitlement data in sync'],
    integrations: [
      { name: 'Billing REST API', kind: 'rest', description: 'Create subscriptions and invoices.' },
      { name: 'Billing webhook', kind: 'webhook', description: 'Receive payment lifecycle events.' },
      { name: 'CRM endpoint', kind: 'rest', description: 'Sync account records.' },
    ],
    workflows: [
      { name: 'Subscription paid → grant access', description: 'Provision access after payment.', trigger: 'webhook' },
      { name: 'Payment failed → dunning', description: 'Start the dunning sequence.', trigger: 'event' },
    ],
  },
  {
    slug: 'logistics',
    name: 'Logistics',
    industry: 'logistics',
    description:
      'Shipments, carrier integrations, proof of delivery and exception handling.',
    modules: ['customers', 'orders', 'inventory', 'notifications', 'settings'],
    objectives: ['Ship on time', 'Resolve carrier exceptions', 'Keep tracking accurate'],
    integrations: [
      { name: 'Carrier REST API', kind: 'rest', description: 'Create shipments and read tracking.' },
      { name: 'Carrier status webhook', kind: 'webhook', description: 'Receive tracking events.' },
      { name: 'Warehouse scanner endpoint', kind: 'rest', description: 'Sync pick and pack events.' },
    ],
    workflows: [
      { name: 'Shipment created → carrier booking', description: 'Book the carrier and store tracking.', trigger: 'event' },
      { name: 'Delivery exception → notify', description: 'Inform the customer about a delay.', trigger: 'webhook' },
    ],
  },
  {
    slug: 'education',
    name: 'Education',
    industry: 'education',
    description:
      'Enrolments, cohorts, attendance and fee collection for schools and training providers.',
    modules: ['customers', 'products', 'bookings', 'billing', 'notifications', 'settings'],
    objectives: ['Enrol students without errors', 'Collect fees on time', 'Track attendance'],
    integrations: [
      { name: 'Student information system', kind: 'rest', description: 'Create enrolments and read cohorts.' },
      { name: 'Payment gateway', kind: 'rest', description: 'Record fee payments.' },
      { name: 'Notification service', kind: 'webhook', description: 'Send class updates.' },
    ],
    workflows: [
      { name: 'Enrolment → student record', description: 'Create the student record after enrolment.', trigger: 'event' },
      { name: 'Fee received → receipt', description: 'Issue a receipt after payment.', trigger: 'webhook' },
    ],
  },
  {
    slug: 'custom',
    name: 'Custom business',
    industry: 'custom',
    description:
      'Start from an empty operation and choose modules, integrations and workflows yourself.',
    modules: ['customers', 'orders', 'notifications', 'settings'],
    objectives: ['Build a custom operation'],
    integrations: [{ name: 'Custom REST API', kind: 'rest', description: 'Connect any REST endpoint.' }],
    workflows: [{ name: 'Custom workflow', description: 'Start with a blank trigger.', trigger: 'manual' }],
  },
];

export const TEMPLATE_BY_SLUG: Record<string, BusinessTemplate> = Object.fromEntries(
  BUSINESS_TEMPLATES.map((t) => [t.slug, t]),
);

export const INDUSTRY_LABEL: Record<string, string> = {
  ecommerce: 'E-commerce',
  retail: 'Retail',
  travel: 'Travel & tourism',
  services: 'Service business',
  saas: 'SaaS business',
  logistics: 'Logistics',
  education: 'Education',
  custom: 'Custom',
};

export const MODULE_LABEL: Record<string, string> = {
  customers: 'Customer management',
  products: 'Products & services',
  orders: 'Orders',
  billing: 'Billing',
  inventory: 'Inventory',
  bookings: 'Bookings',
  notifications: 'Notifications',
  settings: 'Business settings',
};

export const MODULE_SENSITIVITY: Record<string, 'low' | 'medium' | 'high'> = {
  customers: 'medium',
  products: 'low',
  orders: 'medium',
  billing: 'high',
  inventory: 'medium',
  bookings: 'medium',
  notifications: 'low',
  settings: 'low',
};
