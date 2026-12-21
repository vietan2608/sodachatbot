FROM node:22-alpine

WORKDIR /app

# Cài đặt dependencies production
COPY package*.json ./
RUN npm ci --omit=dev

# Copy mã nguồn và knowledge base (không copy .env hoặc service-account.json)
COPY src ./src
COPY scripts ./scripts
COPY Knowledge_base.md ./

ENV NODE_ENV=production

# Cloud Run / Render / Railway sẽ tự truyền biến PORT
EXPOSE 3000

CMD ["node", "src/server.js"]
