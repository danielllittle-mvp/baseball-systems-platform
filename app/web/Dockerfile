# syntax=docker/dockerfile:1
# Baseball ops web app: Vite build served by nginx, which also proxies /api to the API container.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
# Rendered to /etc/nginx/conf.d/default.conf at start-up with the environment's API_UPSTREAM.
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
ENV API_UPSTREAM=http://api:4000
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
