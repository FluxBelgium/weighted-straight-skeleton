#ifdef EMSCRIPTEN
// Wasm cannot switch the FPU to round upward, as CGAL's interval arithmetic expects, so its intervals come out as
// points and the predicates decide in plain doubles. Near-coincident events can then be ordered inconsistently, down to
// a halfedge structure that a walk never gets round: the patched builder caps its loops for that (see
// patches/). CGAL_ALWAYS_ROUND_TO_NEAREST would make the intervals sound, and those builds exact, but
// rectilinear footprints then fall back to exact arithmetic on nearly every predicate: about 10 times slower.
// #define CGAL_ALWAYS_ROUND_TO_NEAREST
#define CGAL_NO_ASSERTIONS
#define CGAL_NO_PRECONDITIONS
#define CGAL_NO_POSTCONDITIONS
#define CGAL_NO_WARNINGS
#include <emscripten.h>
#include <emscripten/bind.h>
#endif

#include <cstdint>
#include <tuple>
#include <unordered_map>
#include <vector>
#include <CGAL/Uncertain.h>
#include <CGAL/enum.h>
#include <CGAL/Exact_predicates_inexact_constructions_kernel.h>
#include <CGAL/Polygon_with_holes_2.h>
#include <CGAL/create_weighted_straight_skeleton_from_polygon_with_holes_2.h>
#include <boost/shared_ptr.hpp>

// An undecided predicate takes the lower bound of its interval instead of throwing to fall back to exact arithmetic.
// Without CGAL_ALWAYS_ROUND_TO_NEAREST the intervals are points, so this only decides the rare case they are not, as
// fast as the rest.
template <>
bool CGAL::Uncertain<bool>::make_certain() const
{
    return _i;
}

template <>
CGAL::Sign CGAL::Uncertain<CGAL::Sign>::make_certain() const
{
    return _i;
}

typedef CGAL::Exact_predicates_inexact_constructions_kernel K;
typedef K::Point_2 Point_2;
typedef CGAL::Polygon_2<K> Polygon_2;
typedef CGAL::Polygon_with_holes_2<K> Polygon_with_holes;
typedef CGAL::Straight_skeleton_2<K> Ss;
typedef boost::shared_ptr<Ss> SsPtr;

// Decodes rings from data into poly, and returns whether CGAL can build its skeleton: every ring simple, the outer one
// counter-clockwise and the holes clockwise. CGAL only checks that under assertions, and on such a ring it can read
// through a null handle, which Wasm does not trap: the heap is then corrupt for every later call.
// Data contains a list of rings, each ring is represented by a number of points (uint32_t), followed by the points
// themselves (each point is represented by 2 floats: x, y).
// The last value is 0.
bool decode_polygon(void* data, Polygon_with_holes& poly)
{
    uint32_t* data_uint32 = (uint32_t*)data;
    uint32_t points = data_uint32[0];

    if (points < 3)
    {
        return false;
    }

    ++data_uint32;

    Polygon_2 outer;
    Polygon_2 hole;
    bool outer_set = false;
    bool valid = true;

    while (points != 0)
    {
        Polygon_2* target = outer_set ? &hole : &outer;

        for (long i = 0; i < points; i++)
        {
            float x = *((float*)data_uint32 + i * 2);
            float y = *((float*)data_uint32 + i * 2 + 1);

            target->push_back(Point_2(x, y));
        }

        data_uint32 += points * 2;

        points = data_uint32[0];

        ++data_uint32;

        if (!outer_set)
        {
            valid = valid && outer.size() >= 3 && outer.is_simple() && outer.is_counterclockwise_oriented();
            poly = Polygon_with_holes(outer);
            outer_set = true;
        }
        else
        {
            valid = valid && hole.size() >= 3 && hole.is_simple() && hole.is_clockwise_oriented();
            poly.add_hole(hole);
            hole.clear();
        }
    }

    return valid;
}

// Decodes the weights: rowCount rows, row i holding rowSizesPtr[i] floats, one per edge of ring i.
// CGAL gives weight k to the edge that ends at vertex k; the JS wrapper already orders them that way.
std::vector<std::vector<double>> decode_weights(const float* weightsPtr, const unsigned int* rowSizesPtr, unsigned int rowCount)
{
    std::vector<std::vector<double>> weights;
    weights.reserve(rowCount);

    unsigned int offset = 0;
    for (unsigned int i = 0; i < rowCount; ++i)
    {
        const unsigned int rowSize = rowSizesPtr[i];
        weights.emplace_back(weightsPtr + offset, weightsPtr + offset + rowSize);
        offset += rowSize;
    }

    return weights;
}

// Serializes a skeleton into a format that can be sent to the JS side.
// The first part of the data describes the vertices:
// The first value (uint32_t) specifies the number of vertices.
// After that, each vertex is represented by 3 floats: x, y, time.
// Then, the second part describes the faces:
// Each face is represented by a uint32_t specifying the number of vertices in the face, followed by the indices
// of its vertices (also uint32_t).
// The last value is 0.
void* serialize_skeleton(SsPtr iss)
{
    if (iss == nullptr)
    {
        return nullptr;
    }

    std::unordered_map<Ss::Vertex_const_handle, uint32_t> vertex_map;
    std::vector<std::tuple<float, float, float>> vertices;

    for (auto vertex = iss->vertices_begin(); vertex != iss->vertices_end(); ++vertex)
    {
        const Point_2& point = vertex->point();

        vertices.emplace_back(point.x(), point.y(), vertex->time());
        vertex_map[vertex] = vertices.size() - 1;
    }

    std::vector<std::vector<uint32_t>> faces;
    size_t total_vertices = 0;

    // A face has fewer halfedges than the skeleton: a walk that has not got back to its start by then never will.
    const size_t max_face_size = iss->size_of_halfedges();

    for (auto face = iss->faces_begin(); face != iss->faces_end(); ++face)
    {
        std::vector<uint32_t> face_polygon;

        for (auto h = face->halfedge();;)
        {
            if (face_polygon.size() >= max_face_size)
            {
                return nullptr;
            }

            face_polygon.push_back(vertex_map[h->vertex()]);
            ++total_vertices;

            h = h->next();

            if (h == face->halfedge())
            {
                break;
            }
        }

        faces.push_back(std::move(face_polygon));
    }

    const size_t total_size = 1 + vertices.size() * 3 + faces.size() + total_vertices + 1;
    uint32_t* data = (uint32_t*)malloc(total_size * sizeof(uint32_t));
    float* data_float = (float*)data;
    size_t i = 0;

    data[i++] = vertices.size();

    for (const auto& vertex : vertices)
    {
        data_float[i++] = std::get<0>(vertex);
        data_float[i++] = std::get<1>(vertex);
        data_float[i++] = std::get<2>(vertex);
    }

    for (const auto& face : faces)
    {
        data[i++] = face.size();

        for (const uint32_t vertex_index : face)
        {
            data[i++] = vertex_index;
        }
    }

    data[i++] = 0;

    return data;
}

extern "C"
{
    EMSCRIPTEN_KEEPALIVE
    void* create_weighted_straight_skeleton(void* data, float* weightsPtr, unsigned int* rowSizesPtr, unsigned int rowCount)
    {
        Polygon_with_holes pwh;
        if (!decode_polygon(data, pwh))
        {
            return nullptr;
        }

        const std::vector<std::vector<double>> weights = decode_weights(weightsPtr, rowSizesPtr, rowCount);

        return serialize_skeleton(CGAL::create_interior_weighted_straight_skeleton_2(pwh, weights, K()));
    }
}
