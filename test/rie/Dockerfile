# The function as Lambda runs it: the layer unpacked at /opt (Bun at /opt/bin/bun, /opt/bootstrap)
# and the bundled handler at ${LAMBDA_TASK_ROOT}/index.js, under the Runtime Interface Emulator
# that the base image ships. Build context: a directory holding `layer/` and `index.js`.
# al2023, pinned by the digest of its multi-arch manifest list.
FROM public.ecr.aws/lambda/provided:al2023@sha256:21e332637522825aa8f59dbb5a357f99c5238d5ffeb1e2e0db1fe903e9d608f6

COPY layer/ /opt/
COPY index.js ${LAMBDA_TASK_ROOT}/index.js

ENV _HANDLER=index.handler
ENTRYPOINT ["/usr/local/bin/aws-lambda-rie", "/opt/bootstrap"]
