# The Node version should always match what's in .nvmrc.
FROM node:26.15.1-slim
WORKDIR /opt/cboard-api/

# Install dependencies first so this layer is reused until they change.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

# The app only reads its files, so it does not need to own them or run as root.
USER node

EXPOSE 80 10010
CMD ["npm", "start"]
