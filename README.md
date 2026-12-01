# Good Servant

(Repository: HouseChurchApp.) Each church has its own address, `{slug}.goodservant.app`; `goodservant.app` is the landing page and central sign-in. Locally: `localhost:3000` is the landing page and `{slug}.localhost:3000` each church (e.g. `citychurch.localhost:3000`, `test-church.localhost:3000`).

A bilingual (EN/ES) web app for managing a network of house churches — discipleship tracking, pastor training, attendance, prayer requests, and member management.

Built with Next.js, Neon PostgreSQL, and NextAuth.js.

## Tech Stack

- **Framework**: Next.js 15 (App Router)
- **Database**: Neon PostgreSQL
- **Authentication**: NextAuth.js
- **Styling**: Tailwind CSS + Custom CSS Variables
- **Icons**: Lucide React
- **Internationalization**: Custom context-based i18n (EN/ES)

## Getting Started

### Prerequisites

- Node.js 18+ and npm
- Neon PostgreSQL database account
- Environment variables configured

### Installation

1. Clone the repository
2. Install dependencies:

```bash
npm install
```

3. Copy `.env.example` to `.env.local` and fill in your values:

```bash
cp .env.example .env.local
```

Fill in:
- `DATABASE_URL`: Your Neon PostgreSQL connection string
- `NEXTAUTH_SECRET`: Generate with `openssl rand -base64 32`
- `NEXTAUTH_URL`: Your application URL (http://localhost:3000 for development)

4. Run the development server:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

## Available Scripts

- `npm run dev` - Start development server
- `npm run build` - Build for production
- `npm start` - Start production server
- `npm run lint` - Run ESLint
- `npm run check:schema` - Verify `src/lib/schema.sql` still matches the live database
- `npm run seed:calendar` - Seed the 2027 leadership calendar and link it to existing Google events (`-- --dry-run` to preview)

## Leadership calendar (`/calendar`)

Admins create, edit, duplicate, cancel/restore and delete church events. House church pastors get a
read-only view (no internal notes, no sync state). Members get a 403 from the page and the API.

The app is the master copy. Every change is pushed one way to the **CityChurch Miami** Google
Calendar, and nothing is read back, so edits made directly in Google are overwritten the next time
the app pushes that event. Internal notes are never sent to Google.

- Dates and times are America/New_York local `DATE`/`TIME` values. `end_date` is inclusive; the
  +1 day for Google's and FullCalendar's exclusive all-day ends happens at the edges
  (`src/lib/googleCalendarSync.ts`, `src/components/calendar/LeadershipCalendar.tsx`).
- Holiday, School and Reminder events, and any cancelled event, are pushed as "free"
  (`transparency: transparent`) so they don't block anyone's time.
- A Google failure never blocks a save: the row is marked `sync_status = 'error'`, shows a warning
  dot, and can be retried from the event or with the **Sync** button (pushes every pending/errored row).
- Categories, colors and Google colorIds live in `src/lib/calendarCategories.ts`.

### Setup

1. In Google Cloud Console, open the project (the one that holds the Google sign-in OAuth client works)
   and enable the **Google Calendar API**. No billing or free trial is needed.
2. Create a **service account** and a **JSON key** for it. Copy `client_email` and `private_key` into
   `GOOGLE_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, locally in `.env.local`
   and in Vercel. Literal `\n` sequences in the key are converted to newlines.
3. In Google Calendar, open the **CityChurch Miami** calendar → Settings → Share with specific people,
   add the service account email, and choose **"Make changes to events."** Put the calendar's ID
   (Settings → Integrate calendar) in `GOOGLE_CALENDAR_ID`.
4. Apply `scripts/add-calendar-events.sql` to the database, then run `npm run check:schema`.
5. `npm run seed:calendar -- --dry-run` to preview, then `npm run seed:calendar`. It refuses to run
   if any 2027 rows already exist, links each row to the Google event with the same start date and
   exact title, and pushes nothing.
6. Open `/calendar` as an admin and press **Sync** to push anything still pending.

## Schema drift check

`src/lib/schema.sql` is the source of truth for the database, and it is meant to
be exact: a fresh database built from it should run the app, including a first
Planning Center sync.

Keeping it merely *approximately* right has already caused an outage. The file
declared `users.password_hash` as nullable while the live column was `NOT NULL`,
so every new Google sign-in threw a constraint violation that surfaced to users
as "Access Denied".

`npm run check:schema` guards against that. It builds `schema.sql` into a
temporary schema inside a transaction, diffs the result against the live
database, and reports any difference by table — column, constraint, or index,
with what the file says versus what is live. It exits non-zero on drift, and the
same check runs in CI on every pull request and push to `main`
(`.github/workflows/schema-drift.yml`).

The check is strictly read-only. The reference schema is read inside an
explicitly `READ ONLY` transaction, the DDL is built in a randomly named
throwaway schema inside `BEGIN … ROLLBACK` rather than in `public`, and the
script refuses to run at all if `schema.sql` contains transaction control, a
`search_path` change, or an explicit `public.` reference — anything that could
let a statement escape the sandbox.

When it fails, either update `schema.sql` to describe the database, or apply the
migration the file is describing. Do not silence it: a red build here means the
file is lying about production.

### Connections

| Variable | Purpose |
| --- | --- |
| `SCHEMA_SOURCE_URL` | Database whose live schema is the reference. Only `pg_catalog` is queried, so a role with **no table privileges** suffices — it can read the full structure without being able to `SELECT` a row. |
| `SCHEMA_SANDBOX_URL` | Where `schema.sql` is built and thrown away. Needs `CREATE` privilege. Optional; defaults to the source. |

`DATABASE_URL` is accepted as an alias for `SCHEMA_SOURCE_URL`, so locally the
existing `.env.local` is enough. In CI they are separate repository secrets, so
no writable production credential is needed.

Keep `SCHEMA_SOURCE_URL` pointed at **production**. Pointing it at a Neon branch
would compare the file against a stale snapshot — branches diverge from their
parent at creation and never re-sync — which would silently stop detecting the
drift this check exists to catch.

> **Note on pooled connections.** Neon connection strings use a pooled endpoint.
> Never set a session-level `SET` (such as `default_transaction_read_only`) on
> one: the setting persists on the pooled backend after you disconnect and gets
> handed to other clients, including the application. Use transaction-scoped
> `BEGIN TRANSACTION READ ONLY` or `SET LOCAL` instead.

## Project Structure

```
src/
├── app/
│   ├── (auth)/              # Authentication pages
│   │   ├── login/
│   │   └── register/
│   ├── (dashboard)/         # Dashboard pages
│   │   ├── dashboard/
│   │   ├── discipleship/
│   │   ├── incubator/
│   │   ├── groups/          # "House Churches" in the UI
│   │   ├── members/
│   │   ├── attendance/
│   │   └── prayer/
│   ├── layout.tsx           # Root layout
│   ├── page.tsx             # Home page redirect
│   └── globals.css          # Global styles
├── components/              # Reusable components
│   └── Sidebar.tsx
├── context/                 # React context
│   └── LangContext.tsx      # Language/i18n context
└── lib/                     # Utilities
    ├── auth.ts              # NextAuth configuration
    └── db.ts                # Database connection
```

## Features (Planned/In Progress)

- [x] Project scaffolding
- [x] Authentication UI (login/register)
- [x] Bilingual interface (EN/ES)
- [x] Dashboard layout with sidebar
- [x] Database schema (src/lib/schema.sql)
- [ ] Full authentication implementation
- [ ] 7&7 Discipleship tracking
- [ ] Pastor Incubator program
- [ ] House church management
- [ ] Member management
- [ ] Attendance tracking
- [ ] Prayer request system

## Development Notes

### Design System

The app uses custom CSS variables for colors, spacing, and typography:

- **Colors**: `--accent`, `--sidebar-bg`, `--text-primary`, etc.
- **Font**: DM Sans (imported from Google Fonts)
- **Spacing**: `--radius-sm`, `--radius-md`, etc.

All styles are defined in `src/app/globals.css` and can be referenced using CSS custom properties.

### Internationalization

Language switching is handled via `LangContext`. To add new translations:

1. Edit `src/context/LangContext.tsx`
2. Add new keys to both `en` and `es` objects
3. Use `useLang()` hook in components: `const { t } = useLang()`
4. Reference keys: `t('nav.dashboard')`

### Demo Credentials

For testing the login flow:
- Email: `danny@housechurch.local`
- Password: `password123`

(Currently hardcoded for demo purposes - will be connected to database)

## Deployment

### Vercel (Recommended)

1. Push code to GitHub
2. Connect repo to Vercel
3. Set environment variables in Vercel dashboard
4. Deploy!

```bash
npm run build  # Build locally first to test
```

### Environment Variables for Production

- Set `NEXTAUTH_URL` to your production domain
- Ensure `NEXTAUTH_SECRET` is set to a strong value
- Update `DATABASE_URL` for production database
- Set `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` and `GOOGLE_CALENDAR_ID`
  for the leadership calendar (see above)

## Contributing

When adding new pages:

1. Create folder in `src/app/(dashboard)/`
2. Add `page.tsx` with proper layout
3. Update `Sidebar.tsx` navigation if needed
4. Add translations to `LangContext.tsx`

## License

TBD

## Support

For questions or issues, please contact Danny (Admin) or open an issue in the project repository.
