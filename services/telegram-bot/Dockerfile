FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 BOT_STATE_DIR=/state
WORKDIR /app
COPY requirements.lock .
RUN python -m pip install --no-cache-dir --only-binary=:all: -r requirements.lock && mkdir -p /state && chown 10001:10001 /state
COPY bot bot
USER 10001:10001
VOLUME ["/state"]
CMD ["python", "-m", "bot.watch"]
