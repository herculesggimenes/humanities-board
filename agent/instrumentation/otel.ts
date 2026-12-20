import { otel } from "eve/instrumentation/otel";

export default otel({
  sampler: "always_on",
  tracePolicy: () => ({ emit: true, recordInputs: false, recordOutputs: false }),
});
