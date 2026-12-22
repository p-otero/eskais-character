/** Mean landmark distance after the best 2D similarity, as a share of the distance between the eyes' outer corners. */
export function landmarkError(photoPoints: number[], renderPoints: number[]): number {
  const count = Math.min(photoPoints.length, renderPoints.length) / 2
  const mean = (points: number[], axis: number) => {
    let sum = 0
    for (let index = 0; index < count; index++) sum += points[index * 2 + axis] ?? 0
    return sum / count
  }
  const [px, py, rx, ry] = [mean(photoPoints, 0), mean(photoPoints, 1), mean(renderPoints, 0), mean(renderPoints, 1)]
  let dot = 0
  let cross = 0
  let size = 0
  for (let index = 0; index < count; index++) {
    const [ax, ay] = [(renderPoints[index * 2] ?? 0) - rx, (renderPoints[index * 2 + 1] ?? 0) - ry]
    const [bx, by] = [(photoPoints[index * 2] ?? 0) - px, (photoPoints[index * 2 + 1] ?? 0) - py]
    dot += ax * bx + ay * by
    cross += ax * by - ay * bx
    size += ax * ax + ay * ay
  }
  let sum = 0
  for (let index = 0; index < count; index++) {
    const [ax, ay] = [(renderPoints[index * 2] ?? 0) - rx, (renderPoints[index * 2 + 1] ?? 0) - ry]
    const [bx, by] = [(photoPoints[index * 2] ?? 0) - px, (photoPoints[index * 2 + 1] ?? 0) - py]
    sum += Math.hypot((dot * ax - cross * ay) / size - bx, (cross * ax + dot * ay) / size - by)
  }
  const eyes = Math.hypot(
    (photoPoints[33 * 2] ?? 0) - (photoPoints[263 * 2] ?? 0),
    (photoPoints[33 * 2 + 1] ?? 0) - (photoPoints[263 * 2 + 1] ?? 0),
  )
  return sum / count / eyes
}
