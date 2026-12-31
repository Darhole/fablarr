FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
USER 501:20
CMD ["node", "src/main.ts"]
