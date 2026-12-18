FROM homebridge/homebridge:latest

WORKDIR /opt/homebridge-ha-zero
COPY package*.json tsconfig.json config.schema.json ./
RUN npm ci
COPY src ./src
COPY public ./public
RUN npm run build && npm prune --omit=dev

# Register homebridge-ha-zero as a global Homebridge plugin
RUN npm link

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENV HOMEBRIDGE_CONFIG_UI=1
ENV HOMEBRIDGE_CONFIG_UI_PORT=8581
ENV MCP_PORT=8582
ENV HAP_PORT=51827
ENV CONFIG_DIR=/homebridge

EXPOSE 8581 8582 51826 51827

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
