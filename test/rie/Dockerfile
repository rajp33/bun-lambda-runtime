# The function as Lambda runs it: the layer unpacked at /opt (Bun at /opt/bin/bun, /opt/bootstrap)
# and the bundled handler at ${LAMBDA_TASK_ROOT}/index.js, under the Runtime Interface Emulator
# that the base image ships. Build context: a directory holding `layer/` and `index.js`.
FROM public.ecr.aws/lambda/provided:al2023

COPY layer/ /opt/
COPY index.js ${LAMBDA_TASK_ROOT}/index.js

ENV _HANDLER=index.handler
ENTRYPOINT ["/usr/local/bin/aws-lambda-rie", "/opt/bootstrap"]
