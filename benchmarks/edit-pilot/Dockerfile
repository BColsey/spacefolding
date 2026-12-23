# Contains the tools for a single edit trial. No history, solutions or model are copied.
FROM node:22.17.0-bookworm@sha256:2fa6c977460b56d4d8278947ab56faeb312bc4cc6c4cf78920c6de27812f51c5
WORKDIR /runner
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit && npm cache clean --force
COPY benchmarks/task-success/*.ts ./benchmarks/task-success/
COPY benchmarks/edit-pilot/judge.ts ./benchmarks/edit-pilot/
USER node
ENTRYPOINT ["node", "--import", "tsx", "benchmarks/edit-pilot/judge.ts"]
