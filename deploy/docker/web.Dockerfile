# The tenant app and console as static files behind nginx, as on OCI (nginx :8080).
# Build-time settings come in as args: Vite bakes VITE_* into the bundle, and no .env file
# is copied in (see .dockerignore), so a local image can never pick up production keys.
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_ASK_RISYS=false
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY VITE_ASK_RISYS=$VITE_ASK_RISYS
RUN npx vite build --outDir /out

FROM nginx:1.29-alpine
COPY deploy/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /out /usr/share/nginx/html
