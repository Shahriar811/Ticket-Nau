# Ticket Nau

Ticket Nau is a full-stack cinema booking demo. Customers can browse movies, check which seats are available, reserve up to eight seats, and print QR tickets. Cinema administrators manage the movie catalog, posters, screenings, prices, and occupancy from a separate dashboard.

**Stack** — Node.js 24, Express, EJS, SQLite, and vanilla JavaScript. Checkout is simulated.

## Run locally

Install Node.js 24 LTS, then clone the repository and start the server.

```sh
git clone https://github.com/Shahriar811/Ticket-Nau.git
cd Ticket-Nau
npm ci
npm start
```

Open [Ticket Nau](http://localhost:3000). Use `npm run dev` for automatic restarts after server code changes. The database is stored in `database/ticket_nau.db` by default, and uploaded posters are saved in `public/uploads`.

### Try both roles

| Role | Email | Password |
| --- | --- | --- |
| Guest | `user@ticketnau.com` | `user123` |
| Admin | `admin@ticketnau.com` | `admin123` |

- **Guest** — Browse movies, open a screening, select available seats, and sign in to confirm. A booking can contain up to eight seats. My bookings shows every ticket and its status.
- **Admin** — Use Movies to add or edit listings, paste a poster URL, upload a poster, or remove the current poster. Use Showtimes to schedule screenings, set prices, reschedule screenings, and inspect seat occupancy.
- The scheduler checks the auditorium for overlaps and leaves 20 minutes for turnover. Dates and times use `CINEMA_TIME_ZONE`, which defaults to `Asia/Dhaka`.
- A rescheduled screening keeps its existing seats and ticket prices. Once it has ticket history, the movie, auditorium, and format are fixed. Cancelling an upcoming screening marks its tickets cancelled. Removing a movie with ticket history archives it and cancels its upcoming screenings.

A fresh development database includes screenings over the next three days. To make a separate disposable demo later, use `TICKET_NAU_DB_PATH=:memory:` or point that variable at a new database file. For an existing catalog, schedule new screenings from the admin panel.

## Optional configuration

Copy `.env.example` to `.env` if you need to change the port or cinema time zone, or enable movie import. Set either `TMDB_ACCESS_TOKEN` or `TMDB_API_KEY` to enable search and autofill in the admin movie form. Manual entry works without TMDB credentials.

## Deploy on Railway

1. Create a service from this GitHub repository on Railway and attach a volume to the service at `/data`. The app uses Railway's volume mount path automatically for its database and poster uploads.
2. Set the service variables below before the first deploy. Railway supplies the listening port. The service starts with `npm start`.
3. Set the health check path to `/healthz`. In **Settings → Networking → Public Networking**, select **Generate Domain**.

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `JWT_SECRET` | A unique secret of at least 32 characters |
| `ADMIN_EMAIL` | The email address for your first admin account |
| `ADMIN_PASSWORD` | A password of at least 12 characters and at most 72 bytes |
| `SEED_SAMPLE_CATALOG` | Set to `true` to load sample movies and three days of screenings on an empty database |

Public deployments use HTTPS cookies and disable the built-in demo credentials. For another Node host, set `TICKET_NAU_DATA_DIR` to an absolute path on its persistent disk and deploy a single instance.

## Project layout

| Path | Contents |
| --- | --- |
| `routes/` | Customer, booking, authentication, and admin routes |
| `database/init.js` | Schema, migrations, and sample data |
| `views/` | EJS templates for the public site and dashboards |
| `public/` | Styles, browser scripts, and sample movie artwork |

Movie artwork and metadata are provided by TMDB. Ticket Nau is not endorsed or certified by TMDB.
