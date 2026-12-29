FROM python:3.13-slim
WORKDIR /srv
COPY fleetscope_core ./fleetscope_core
USER 65534:65534
EXPOSE 8000
CMD ["python", "-B", "-m", "fleetscope_core.api"]
