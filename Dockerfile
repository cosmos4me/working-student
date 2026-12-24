FROM node:24-bookworm-slim
ENV NODE_ENV=production PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONUTF8=1
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates util-linux && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/venv
WORKDIR /app
COPY requirements.txt ./
RUN /opt/venv/bin/pip install --no-cache-dir -r requirements.txt
COPY ["공시자료 웹", "./공시자료 웹"]
COPY ["공시자료 정리 코드", "./공시자료 정리 코드"]
COPY ["데이터 정리 코드", "./데이터 정리 코드"]
COPY deployment/container-entrypoint.sh /usr/local/bin/working-student-entrypoint
RUN chmod +x /usr/local/bin/working-student-entrypoint && mkdir -p /var/data/working-student && chown node:node /var/data/working-student
ENV PORT=10000 ENERGY_DEPLOYED=1 ENERGY_SPREADSHEET_ENGINE=portable ENERGY_PYTHON=/opt/venv/bin/python ENERGY_APP_DATA=/var/data/working-student
EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/working-student-entrypoint"]
CMD ["node", "공시자료 웹/server.mjs"]
