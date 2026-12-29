export const permissions = [
  ['dashboard.read', 'Dashboard', 'View workspace overview'],
  ['users.read', 'Users', 'View company users'],
  ['roles.read', 'Roles', 'View roles and permissions'],
  ['sites.read', 'Plants', 'View assigned plants'],
  ['users.create', 'Users', 'Create company users'],
  ['users.update', 'Users', 'Edit company users'],
  ['users.change_status', 'Users', 'Activate or deactivate users'],
  ['users.assign_role', 'Users', 'Change a user role'],
  ['users.invite', 'Users', 'Send invitations'],
  ['users.reset_password', 'Users', 'Send password resets'],
  ['users.retry_setup', 'Users', 'Retry account setup'],
  ['users.assign_plants', 'Users', 'Assign user plant access'],
  ['users.delete', 'Users', 'Remove a user and free their email'],
  ['roles.create', 'Roles', 'Create custom roles'],
  ['roles.update', 'Roles', 'Edit custom roles'],
  ['roles.delete', 'Roles', 'Delete unassigned custom roles'],
  ['sites.create', 'Plants', 'Create plants'],
  ['sites.update', 'Plants', 'Edit plants'],
  ['sites.change_status', 'Plants', 'Activate or deactivate plants'],
  ['sites.read_all', 'Plants', 'Access all company plants'],
  ['audit.read', 'Audit log', 'Read company audit history'],
  ['masters.read', 'Masters', 'View planning master data'],
  ['masters.manage', 'Masters', 'Maintain planning masters'],
  ['suppliers.manage', 'Masters', 'Maintain suppliers and item sourcing'],
  ['customers.manage', 'Masters', 'Maintain customers'],
  ['imports.create', 'Masters', 'Validate and import files'],
  ['orders.read', 'Demand', 'View customer and production orders'],
  ['orders.create', 'Demand', 'Create customer orders and import production orders'],
  ['orders.update', 'Demand', 'Edit and cancel customer orders'],
  ['demand.import', 'Demand', 'Import demand history'],
  ['inventory.read', 'Materials', 'View stock and movements'],
  ['inventory.move', 'Materials', 'Post stock receipts and issues'],
  ['inventory.adjust', 'Materials', 'Post opening stock, adjustments and reversals'],
  ['planning.read', 'Availability', 'View buffer board and planning results'],
  ['planning.run', 'Availability', 'Recalculate buffers on demand'],
  ['buffers.manage', 'Availability', 'Maintain buffer profiles and buffer settings'],
  ['schedule.publish', 'Availability', 'Publish a calculated schedule as the committed plan'],
  ['schedule.plan', 'Availability', 'Change the schedule: move, club and declub orders'],
  ['schedule.insert', 'Availability', 'Insert customer orders into the schedule and quote dates'],
  [
    'production.execute',
    'Availability',
    'Release make orders, release and complete work orders, log downtime',
  ],
  ['masters.cycle_time', 'Availability', 'Adopt corrected cycle times from completed work orders'],
  ['planning.tools', 'Availability', 'Maintain events, schemes, targets and space limits'],
  [
    'purchase.expedite',
    'Availability',
    'Approve expedite requests and record supplier confirmations',
  ],
  ['purchase.read', 'Materials', 'View purchase orders and proposals'],
  ['purchase.create', 'Materials', 'Create, edit and import purchase orders'],
  ['purchase.approve', 'Materials', 'Approve or reject purchase proposals'],
  ['work_orders.update', 'Production', 'Record production progress'],
  ['downtime.create', 'Production', 'Record resource downtime'],
  ['shopfloor.sections', 'Production', 'Maintain shop floor sections and post people to them'],
  [
    'shopfloor.read',
    'Production',
    'See the shop floor: machine lists, live floor and shift reports',
  ],
  ['shopfloor.report', 'Production', 'Operator reporting: scan, start, end, quantities and stops'],
  [
    'shopfloor.supervise',
    'Production',
    'Confirm stops, record machine returns, close the shift and reprint a slip',
  ],
  [
    'shopfloor.confirm',
    'Production',
    'Approve the shift schedule, accept a re-plan and mark a shift ready for upload',
  ],
  ['reports.export', 'Reporting', 'Export authorised records'],
  ['reach.read', 'Reach', 'View Reach field masters and readiness'],
  ['reach.manage', 'Reach', 'Maintain Reach field masters'],
  ['reach.delete', 'Reach', 'Remove a Reach record (it stays in the database)'],
  ['files.read', 'Reach', 'View uploaded photos and documents'],
  ['files.upload', 'Reach', 'Upload photos and documents'],
  ['reach.approve', 'Reach', 'Approve new customer accounts and location re-tags'],
  ['reach.setup', 'Reach', 'Change customer types, customer forms and Reach settings'],
  ['reach.attend', 'Reach', 'Start and end your own working day'],
  ['reach.leave', 'Reach', 'Approve leave requests and attendance corrections'],
  ['reach.plan', 'Reach', 'Build and submit your own tour plan'],
  ['reach.plan_approve', 'Reach', 'Approve tour plans and day change requests'],
  ['reach.visit', 'Reach', 'Check in and out of the shops on your own round'],
  ['reach.order', 'Reach', 'Take an order at the shop'],
  ['reach.collect', 'Reach', 'Record a collection against a shop'],
  ['reach.kyc', 'Reach', 'Verify or reject a customer KYC document'],
  ['reach.credit', 'Reach', 'Release an order held for credit'],
  ['reach.invoice', 'Reach', 'Raise an invoice from here, and record or cancel a bill'],
  // Making a claim is a rep's own right and stands alone, like marking your own attendance.
  // Passing one and paying it are two further rights, deliberately apart: the milestone's own
  // acceptance case is that one person cannot do both on the same claim.
  ['reach.expense', 'Reach', 'Make and submit an expense claim of your own'],
  ['reach.expense_approve', 'Reach', 'Pass an expense claim as its manager'],
  ['reach.expense_finance', 'Reach', 'Approve or reject a passed expense claim as finance'],
  // RCH-9. Three acts a rep performs standing at a counter, so all three stand alone exactly as
  // taking an order and collecting money do: none of them drags in the right to read every other
  // rep's round.
  //
  // Collecting a document is deliberately NOT the right that decides one. `reach.kyc` verifies or
  // rejects; a rep who could do both would be approving their own upload, which is the same fault
  // the expense rights were split to avoid. The upload route accepts either, so a back-office user
  // who holds `reach.kyc` today keeps working unchanged.
  //
  // Tagging where a shop actually is was `reach.manage`, the whole field-master edit. Standing at
  // the counter with a device fix is not the same act as renaming a territory, and a rep needs the
  // first without ever being given the second. Where the shop moves far enough to need a decision,
  // that decision stays behind `reach.approve`.
  ['reach.stock', 'Reach', 'Record what is on the shelf at a shop'],
  ['reach.kyc_collect', 'Reach', 'Collect a customer KYC document at the counter'],
  ['reach.tag', 'Reach', 'Tag where a shop actually is'],
];

export const requiredPermissions = {
  // Nobody can report on work they cannot see, and a posting is read from the users screen.
  'shopfloor.sections': ['masters.read', 'users.read', 'sites.read'],
  // Every floor screen asks which plant before it asks anything else, and the plant list is
  // `sites.read`. A floor role without it drew "You do not have permission for this action" where
  // the machine list belongs -- seen on LIVE at Barjora on 29 December 2026, with `shopfloor.read`
  // and `shopfloor.report` both held and working. Writing the dependency here makes the role
  // screen add it by itself, and stops anyone saving a floor role that cannot open a plant.
  'shopfloor.read': ['sites.read'],
  'shopfloor.report': ['shopfloor.read'],
  'shopfloor.supervise': ['shopfloor.read'],
  'shopfloor.confirm': ['shopfloor.read'],
  'users.create': ['users.read', 'roles.read'],
  'users.update': ['users.read', 'roles.read'],
  'users.change_status': ['users.read', 'users.update'],
  'users.assign_role': ['users.read', 'users.update'],
  'users.invite': ['users.read'],
  'users.reset_password': ['users.read'],
  'users.retry_setup': ['users.read'],
  'users.assign_plants': ['users.read', 'sites.read', 'sites.read_all', 'roles.read'],
  'users.delete': ['users.read'],
  'roles.create': ['roles.read'],
  'roles.update': ['roles.read'],
  'roles.delete': ['roles.read'],
  'sites.create': ['sites.read'],
  'sites.update': ['sites.read'],
  'sites.change_status': ['sites.read', 'sites.update'],
  'sites.read_all': ['sites.read'],
  'masters.manage': ['masters.read'],
  'suppliers.manage': ['masters.read'],
  'customers.manage': ['masters.read'],
  'orders.create': ['orders.read', 'masters.read'],
  'orders.update': ['orders.read', 'masters.read'],
  'demand.import': ['orders.read', 'masters.read'],
  'inventory.read': ['masters.read'],
  'inventory.move': ['inventory.read'],
  'inventory.adjust': ['inventory.read'],
  'purchase.read': ['masters.read'],
  'purchase.create': ['purchase.read'],
  'purchase.approve': ['purchase.read'],
  'orders.read': ['masters.read'],
  'planning.read': ['masters.read'],
  'schedule.publish': ['planning.read'],
  'schedule.plan': ['planning.read'],
  'schedule.insert': ['planning.read'],
  'purchase.expedite': ['purchase.read', 'planning.read'],
  'production.execute': ['planning.read', 'orders.read'],
  'masters.cycle_time': ['planning.read', 'masters.read'],
  'planning.tools': ['planning.read'],
  'planning.run': ['planning.read'],
  'buffers.manage': ['planning.read'],
  // Each import type also requires its own maintain permission, checked by the API.
  'imports.create': ['masters.read'],
  // Removing is a step beyond editing, so it needs both.
  'reach.delete': ['reach.read', 'reach.manage'],
  'files.upload': ['files.read'],
  'reach.approve': ['reach.read'],
  // Setup changes the shape of every customer form, so it is read plus maintain plus this.
  'reach.setup': ['reach.read', 'reach.manage'],
  // Marking your own day stands alone on purpose. Depending on reach.read would hand every
  // field rep the day board, everyone else's register and the payroll export.
  // Deciding someone's leave means reading the module and standing inside the attendance
  // screens, which is where the queue is: the decision is taken beside the register it changes.
  'reach.leave': ['reach.read', 'reach.attend'],
  // Building your own month stands alone for the same reason marking your own day does: a rep
  // needs their own plan, not the right to read every other rep's.
  // Deciding someone's month means reading the module the beats and the reps live in, and
  // standing inside the plan screens, which is where the queue is — the same shape as leave.
  'reach.plan_approve': ['reach.read', 'reach.plan'],
  // Taking an order and collecting money are a rep's own acts at the counter, so neither drags
  // in the right to read every other rep's customers — the same shape as attendance and visits.
  // Releasing a held order and deciding a KYC document are decisions taken about somebody else's
  // account, inside the module, so both rest on reading it.
  'reach.credit': ['reach.read'],
  // Deciding a document necessarily includes collecting one, so the right that decides depends on
  // the right that collects. That dependency is the whole reason moving the upload route to
  // `reach.kyc_collect` takes nothing away: anyone who may verify a document may still take one
  // at the counter, and the picker ticks it for them. What it stops is the reverse — a rep who
  // photographs a GST certificate is not thereby allowed to approve it.
  'reach.kyc': ['reach.read', 'reach.kyc_collect'],
  // The same shape, for the same reason. Tagging where a shop is used to be part of maintaining
  // field masters; it is now its own right, and `reach.manage` depends on it so that everyone who
  // could tag a shop yesterday can still tag one today.
  'reach.manage': ['reach.read', 'reach.tag'],
  // Granted to nobody, no invoice can be raised in this system and bills only ever arrive from an
  // ERP. Granted, this module issues its own numbers. The permission is the whole switch, which
  // is why it rests on reading the module rather than on taking orders: the person who bills is
  // not usually the person at the counter.
  'reach.invoice': ['reach.read'],
  'reach.expense_approve': ['reach.read'],
  'reach.expense_finance': ['reach.read'],
};
export const livePermissionCodes = [
  'dashboard.read',
  'users.read',
  'roles.read',
  'sites.read',
  'audit.read',
  'users.create',
  'users.update',
  'users.change_status',
  'users.assign_role',
  'users.invite',
  'users.reset_password',
  'users.retry_setup',
  'users.assign_plants',
  'users.delete',
  'roles.create',
  'roles.update',
  'roles.delete',
  'sites.create',
  'sites.update',
  'sites.change_status',
  'sites.read_all',
  'masters.read',
  'masters.manage',
  'suppliers.manage',
  'customers.manage',
  'imports.create',
  'orders.read',
  'orders.create',
  'orders.update',
  'demand.import',
  'inventory.read',
  'inventory.move',
  'inventory.adjust',
  'purchase.read',
  'purchase.create',
  'purchase.approve',
  'planning.read',
  'planning.run',
  'buffers.manage',
  'schedule.publish',
  'schedule.plan',
  'schedule.insert',
  'purchase.expedite',
  'production.execute',
  'masters.cycle_time',
  'planning.tools',
  'reach.read',
  'reach.manage',
  'reach.delete',
  'files.read',
  'files.upload',
  'reach.approve',
  'reach.setup',
  'reach.attend',
  'reach.leave',
  'reach.plan',
  'reach.plan_approve',
  'reach.visit',
  'reach.order',
  'reach.collect',
  'reach.kyc',
  'reach.credit',
  'reach.invoice',
  'reach.expense',
  'reach.expense_approve',
  'reach.expense_finance',
  'reach.stock',
  'reach.kyc_collect',
  'reach.tag',
  'shopfloor.sections',
  'shopfloor.read',
  'shopfloor.report',
  'shopfloor.supervise',
  'shopfloor.confirm',
];

// Where a permission is actually felt: the module in the sidebar, and the screens it opens or
// unlocks. The roles screen groups by this, so granting a role is a question about menu entries
// ("who may insert an order?") rather than about permission codes.
export const permissionScreens = {
  'dashboard.read': ['Overview', 'Workspace overview'],
  'users.read': ['Users', 'Users'],
  'users.create': ['Users', 'Users'],
  'users.update': ['Users', 'Users'],
  'users.change_status': ['Users', 'Users'],
  'users.assign_role': ['Users', 'Users'],
  'users.invite': ['Users', 'Users'],
  'users.reset_password': ['Users', 'Users'],
  'users.retry_setup': ['Users', 'Users'],
  'users.assign_plants': ['Users', 'Users → plant access'],
  'users.delete': ['Users', 'Users → remove a user and free the email'],
  'roles.read': ['Roles & permissions', 'Roles & permissions'],
  'roles.create': ['Roles & permissions', 'Roles & permissions'],
  'roles.update': ['Roles & permissions', 'Roles & permissions'],
  'roles.delete': ['Roles & permissions', 'Roles & permissions'],
  'sites.read': ['Plants', 'Plants'],
  'sites.create': ['Plants', 'Plants'],
  'sites.update': ['Plants', 'Plants'],
  'sites.change_status': ['Plants', 'Plants'],
  'sites.read_all': ['Plants', 'Plants → every plant of the company'],
  'audit.read': ['Audit log', 'Audit log'],
  'masters.read': ['Availability', 'Every Availability screen'],
  'masters.manage': [
    'Availability',
    'Masters & setup: Units, Items, Calendars, Capacity & Changeover, Product Routing, BOMs, Stock locations',
  ],
  'suppliers.manage': ['Availability', 'Masters & setup: Suppliers, Item sourcing'],
  'customers.manage': ['Availability', 'Masters & setup: Customers'],
  'imports.create': ['Availability', 'Imports, File import'],
  'orders.read': ['Availability', 'Customer orders, Production orders, Demand History'],
  'orders.create': ['Availability', 'Customer orders, Production orders'],
  'orders.update': ['Availability', 'Customer orders'],
  'demand.import': ['Availability', 'Demand History'],
  'inventory.read': ['Availability', 'Stock, Stock & Service'],
  'inventory.move': ['Availability', 'Stock → receipts and issues'],
  'inventory.adjust': ['Availability', 'Stock → opening stock, adjustments, reversals'],
  'planning.read': ['Availability', 'Every planning screen of both engines'],
  'planning.run': ['Availability', 'Buffer Board & Exceptions → recalculate'],
  'buffers.manage': ['Availability', 'Parts & Buffer Profiles, Workbench'],
  'schedule.publish': ['Availability', 'Scheduler → publish the plan'],
  'schedule.plan': ['Availability', 'Scheduler, Club / date scenarios'],
  'schedule.insert': ['Availability', 'Insert an order, Pending Orders to Plan'],
  'production.execute': ['Availability', 'Execution Loop, Work Orders & Downtime'],
  'masters.cycle_time': ['Availability', 'Master-Data Audit → adopt a corrected cycle time'],
  'planning.tools': [
    'Availability',
    'Events & Seasons, Scheme Intake, Target Mode, Space Mode, Assumptions',
  ],
  'purchase.expedite': ['Availability', 'Material expedites'],
  'purchase.read': ['Availability', 'Proposed Orders, Buffers & POs'],
  'purchase.create': ['Availability', 'Buffers & POs'],
  'purchase.approve': ['Availability', 'Proposed Orders → approve or reject'],
  'work_orders.update': ['Production', 'Work Orders & Downtime'],
  'downtime.create': ['Production', 'Work Orders & Downtime'],
  'shopfloor.sections': ['Production', 'Shop floor → Sections, Section postings'],
  'shopfloor.read': [
    'Production',
    'Shop floor → Shift schedule (read), Machines, Machine stops, Re-plan requests, Remakes & exceptions, Live floor, Shift report',
  ],
  'shopfloor.report': ['Production', 'Shop floor → My machine (scan, start, end, stop)'],
  'shopfloor.supervise': [
    'Production',
    'Shop floor → Machine stops → confirm, Remakes & exceptions, Live floor, Shift report (read), Lot slips → print',
  ],
  'shopfloor.confirm': [
    'Production',
    'Shop floor → Shift schedule (approve), Lot slips → print, Re-plan requests → accept, Shift report → confirm',
  ],
  'reports.export': ['Reporting', 'Exports'],
  'reach.read': ['Reach', 'Every Reach screen'],
  'reach.manage': [
    'Reach',
    'Field masters: Territories, Rep grades, Field reps, Leave types, Holidays',
  ],
  'reach.delete': ['Reach', 'Field masters → remove a record'],
  'files.read': ['Reach', 'Photos and documents: selfie, KYC, receipt, shelf photo'],
  'files.upload': ['Reach', 'Photos and documents → upload'],
  'reach.approve': ['Reach', 'Approvals: new customer accounts, location re-tags'],
  'reach.setup': ['Reach', 'Setup: customer types, customer form, Reach settings'],
  'reach.attend': ['Reach', 'Attendance → start and end my day'],
  'reach.leave': ['Reach', 'Attendance → approve leave and corrections'],
  'reach.plan': ['Reach', 'Tour plan → my plan, my adherence'],
  'reach.plan_approve': ['Reach', 'Tour plan → approve a month and day change requests'],
  'reach.visit': ['Reach', 'Field app → check in, check out and the day’s calls'],
  'reach.order': ['Reach', 'Customer 360 → take an order'],
  'reach.collect': ['Reach', 'Customer 360 → record a collection'],
  'reach.kyc': ['Reach', 'Customer 360 → verify or reject a KYC document'],
  'reach.credit': ['Reach', 'Held orders → release an order held for credit'],
  'reach.invoice': ['Reach', 'Customer 360 → raise an invoice, record or cancel a bill'],
  'reach.expense': ['Reach', 'Expenses → my claim'],
  'reach.expense_approve': ['Reach', 'Expenses → claims to pass'],
  'reach.expense_finance': ['Reach', 'Expenses → claims to approve and pay'],
  'reach.stock': ['Reach', 'Visit → stock and display'],
  'reach.kyc_collect': ['Reach', 'Visit → collect a KYC document'],
  'reach.tag': ['Reach', 'Visit → tag where the shop is'],
};

// The module and screens a permission belongs to, falling back to its catalogue module.
export function permissionPlacement(code, module = '') {
  const found = permissionScreens[code];
  return { module: found?.[0] ?? module, screens: found?.[1] ?? module };
}
