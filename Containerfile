FROM registry.access.redhat.com/ubi9/nodejs-22 AS builder
WORKDIR /opt/app-root/src
COPY --chown=1001:0 package*.json ./
RUN npm ci
COPY --chown=1001:0 . .
RUN npm run typecheck && npm run build

FROM registry.access.redhat.com/ubi9/nginx-124
COPY --from=builder --chown=1001:0 /opt/app-root/src/dist /opt/app-root/src
COPY --chown=1001:0 config/nginx.conf /etc/nginx/nginx.conf
RUN chmod 644 /etc/nginx/nginx.conf && chmod -R g+rX /opt/app-root/src
EXPOSE 8080
USER 1001:0
CMD ["nginx", "-g", "daemon off;"]
