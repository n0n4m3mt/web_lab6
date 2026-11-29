# URL Shortener REST API (Лабораторна робота № 6)

Сервіс скорочення посилань, побудований на **Node.js (Express.js)** та **PostgreSQL** із використанням підходу **Design-First (OpenAPI 3.0)** та контейнеризації **Docker Compose**.

## Вимоги
- Docker та Docker Compose

## Швидкий старт

1. Клонуйте репозиторій:
   ```bash
   git clone https://github.com
   cd web_lab6
   ```

2. Створіть файл `.env` на основі шаблону `.env.sample`:
   ```bash
   cp .env.sample .env
   ```

3. Запустіть сервіс і базу даних у контейнерах:
   ```bash
   docker compose up --build -d
   ```

4. Перевірте роботу:
   - Перевірка стану БД: `http://localhost:8080/health`
   - Інтерактивна документація Swagger UI: `http://localhost:8080/docs`

## Зупинка сервісу
- Зі збереженням даних у базі: `docker compose down`
- З повним видаленням даних (volume): `docker compose down -v`
