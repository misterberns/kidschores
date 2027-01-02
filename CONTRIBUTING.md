# Contributing to KidsChores

Thanks for your interest in contributing! This guide will help you get started.

## Prerequisites

- Node.js 22+
- Python 3.13+
- Docker and Docker Compose
- Git

## Development Setup

### Backend

```bash
cd backend
python -m venv venv
source venv/bin/activate  # Windows: venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

The API will be available at `http://localhost:8000/api/docs` (Swagger UI).

### Frontend

```bash
cd frontend
npm install
npm run dev
```

The dev server runs at `http://localhost:5173` and proxies `/api` to port 8000.

### Docker (Full Stack)

```bash
cp .env.example .env
# Edit .env with your JWT_SECRET_KEY
docker compose up -d --build
```

Access at `http://localhost:3103`.

## Running Tests

All three suites run automatically in CI (`.github/workflows/ci.yml`) on every
push and PR: frontend checks (lint/typecheck/build/vitest), backend pytest, and
the full e2e suite against a compose stack built on the runner.

### Backend Tests (pytest)

```bash
cd backend
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest tests/
```

Runs against an ephemeral SQLite database — no running stack needed.

### E2E Tests (Playwright)

```bash
cd e2e
npm install
npx playwright install

# Run against a running instance
API_URL=http://localhost:3103 npx playwright test

# Run with UI
API_URL=http://localhost:3103 npx playwright test --ui
```

The main E2E suite lives in `e2e/` and runs against a running stack. It resets the
database between tests via `/api/test/reset`, so the target instance must be started
with `ENVIRONMENT=development` (or `test`) — never point it at a production instance.

### Frontend Unit Tests (Vitest)

```bash
cd frontend
npm test          # vitest run
```

## Code Style

- **Python**: Follow PEP 8. Use type hints for function signatures.
- **TypeScript**: ESLint config is included. Run `npm run lint` to check.
- **Commits**: Use [Conventional Commits](https://www.conventionalcommits.org/) format:
  - `feat: add new feature`
  - `fix: resolve bug`
  - `docs: update documentation`
  - `refactor: restructure code`
  - `test: add or update tests`

## Pull Request Process

1. Fork the repository
2. Create a feature branch (`git checkout -b feat/my-feature`)
3. Make your changes
4. Run tests to ensure nothing is broken
5. Commit with a descriptive message following Conventional Commits
6. Push to your fork and open a Pull Request
7. Describe your changes in the PR description

## Project Structure

```
backend/app/
  routers/         # API endpoint handlers (incl. badges.py, challenges.py)
  models.py        # SQLAlchemy database models
  schemas.py       # Pydantic request/response schemas
  config.py        # Environment variable configuration
  observability.py # Request-ID middleware, JSON logging, optional Sentry
  services/        # Business logic (email, gamification, push, etc.)
backend/tests/     # Backend pytest suite

frontend/src/
  api/         # Axios API client
  auth/        # Authentication context and components
  pages/       # Page-level components
  components/  # Shared/reusable components (ui/ primitives, gamification/, celebrations/)
  theme/       # Theme system (colors, seasonal themes)
```

Describe your change under `[Unreleased]` in `CHANGELOG.md` and leave the version number
alone; the release sets it. See [docs/RELEASE.md](docs/RELEASE.md) for what the numbers
mean and the release checklist.

## Reporting Bugs

Open a [GitHub Issue](https://github.com/misterberns/kidschores/issues) with:
- Steps to reproduce
- Expected vs actual behavior
- Browser/OS information
- Screenshots if applicable

## Feature Requests

Open a [GitHub Issue](https://github.com/misterberns/kidschores/issues) with the `enhancement` label describing:
- The problem you're trying to solve
- Your proposed solution
- Any alternatives you've considered
